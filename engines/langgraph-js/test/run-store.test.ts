import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Annotation, type BaseCheckpointSaver, END, MemorySaver, START, StateGraph } from "@langchain/langgraph";

import type { Json } from "../src/expressions.js";
import { ModelCallError } from "../src/model-call.js";
import { WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";
import { BEGIN, countingModel, definition, during, execute, interrupt, LLM, newFile, outcome, refused } from "./stored-runs.js";

const SOON = { timeout: 30_000 };

test("checkpoints are those of LangGraph's own store, also after the file was reopened", async (context) => {
  const file = await newFile(context);
  const State = Annotation.Root({ text: Annotation<string>, seen: Annotation<string[]>({ reducer: (left, right) => [...left, ...right], default: () => [] }) });
  const memory = new MemorySaver();
  let failing = true;
  const graph = (checkpointer: BaseCheckpointSaver) => new StateGraph(State)
    .addNode("a", ({ text }) => ({ text: `${text}a`, seen: ["a"] }))
    .addNode("b", ({ text }) => {
      if (failing) throw new Error("stop");
      return { text: `${text}b`, seen: ["b"] };
    })
    .addNode("c", () => ({ seen: ["c"] }))
    .addEdge(START, "a").addEdge("a", "b").addEdge("a", "c").addEdge("b", END).addEdge("c", END).compile({ checkpointer });
  const config = { configurable: { thread_id: "t" }, durability: "sync" as const };
  const both = async (input: { text: string } | null) => {
    const stored = await during(file, async (store) => {
      const native = graph(store.checkpoints);
      const result = await native.invoke(input, config).catch((error: Error) => error.message);
      let kept = 0;
      for await (const { config: at } of store.checkpoints.list(config)) if (at.configurable?.thread_id === "t") kept++;
      return { result, state: await native.getState(config), kept };
    });
    const native = graph(memory);
    const result = await native.invoke(input, config).catch((error: Error) => error.message);
    const state = await native.getState(config);
    assert.deepEqual(stored.result, result);
    assert.deepEqual([stored.state.values, stored.state.next, stored.state.metadata], [state.values, state.next, state.metadata]);
    assert.deepEqual(stored.state.tasks.map(({ name, error }) => [name, error]), state.tasks.map(({ name, error }) => [name, error]));
    // The file keeps only what continuing needs.
    assert.equal(stored.kept, 1);
  };
  await both({ text: "" });
  failing = false;
  // Branch c has completed, so only b runs again.
  await both(null);
  await both({ text: "again" });
});

test("writes of a step come back in LangGraph's order, and only special ones are replaced", async (context) => {
  const file = await newFile(context);
  const memory = new MemorySaver();
  const metadata = { source: "loop", step: 1, parents: {} } as const;
  const checkpoint = { v: 4, id: "1", ts: "", channel_values: { data: { zero: -0, text: "\ud800" } }, channel_versions: {}, versions_seen: {} };
  const at = { configurable: { thread_id: "t", checkpoint_ns: "", checkpoint_id: "1" } };
  const tuples: unknown[] = [];
  await during(file, async (store) => {
    for (const saver of [memory, store.checkpoints]) {
      await (saver as BaseCheckpointSaver).put({ configurable: { thread_id: "t", checkpoint_ns: "" } }, checkpoint, metadata, {});
      await saver.putWrites(at, [["x", 1], ["__error__", "first"]], "t1", "\u{10000}");
      await saver.putWrites(at, [["x", 2], ["y", null]], "t2", "\uffff");
      await saver.putWrites(at, [["x", 3], ["__error__", "second"]], "t1", "\u{10000}");
      tuples.push((await saver.getTuple(at))!.pendingWrites);
    }
  });
  assert.deepEqual(tuples[1], tuples[0]);
  assert.deepEqual(tuples[0], [["t2", "x", 2], ["t2", "y", null], ["t1", "__error__", "second"], ["t1", "x", 1]]);
  await during(file, async ({ checkpoints }) => {
    const { data } = (await checkpoints.getTuple({ configurable: { thread_id: "t" } }))!.checkpoint.channel_values as { data: { zero: number; text: string } };
    assert.ok(Object.is(data.zero, -0));
    assert.equal(data.text, "\ud800");
    assert.equal(await checkpoints.getTuple({ configurable: { thread_id: "t", checkpoint_id: "2" } }), undefined);
    await checkpoints.deleteThread("t");
    assert.equal(await checkpoints.getTuple(at), undefined);
  });
});

test("a run that has ended gives its result again, and nothing else is kept", async (context) => {
  const file = await newFile(context);
  const { calls, model } = countingModel();
  const source = definition([{ a: { call: LLM, with: { ask: "${ .q }" } } }]);
  const failing = definition([{ a: { call: LLM } }, { b: { raise: { error: { type: "about:blank", status: 418, title: "no" } } } }]);
  const input = { q: 1, other: null };
  const SCHEMA = "https://example.com/s";
  const typed = definition([{ s: { set: { x: 1 } } }], { input: { schema: { resource: { endpoint: SCHEMA } } } });
  await during(file, async (store) => {
    assert.deepEqual((await execute(store, source, { model }, input)).output, { said: { ask: 1 } });
    await assert.rejects(execute(store, failing, { model }, {}, "f"), WorkflowExecutionError);
    await execute(store, typed, { schemas: { [SCHEMA]: "true" } }, input, "t");
  });
  await during(file, async (store) => {
    assert.deepEqual(store.unfinished(), []);
    // The order of the input's keys does not matter.
    assert.deepEqual((await execute(store, source, { model }, { other: null, q: 1 })).output, { said: { ask: 1 } });
    assert.deepEqual(await outcome(execute(store, failing, { model }, {}, "f")), await outcome(executeLiteralWorkflow(failing, {}, { model: countingModel().model })));
    assert.equal(calls.length, 2);
    for (const [run, other, value, options] of [["r", definition([{ a: { call: LLM } }]), input, {}], ["r", source, {}, {}], ["t", typed, input, { schemas: { [SCHEMA]: "{}" } }]] as const) {
      await assert.rejects(execute(store, other, { model, ...options }, value, run), refused("conflict"));
    }
    // A schema document that the workflow does not use is no part of it.
    await execute(store, source, { model, schemas: { [SCHEMA]: "{}" } }, input);
    assert.equal(calls.length, 2);
    store.forget("r");
    assert.deepEqual((await execute(store, source, { model }, { q: 2 })).output, { said: { ask: 2 } });
  });
  const db = new DatabaseSync(file);
  for (const table of ["records", "listeners", "checkpoints", "writes"]) assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n, 0, table);
  db.close();
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("a killed process loses nothing, and holds the file while it lives", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ a: { call: LLM } }, { w: { wait: { seconds: 3 } } }, { b: { set: { waited: true } } }]);
  const started = Date.now();
  const child = spawn(process.execPath, [fileURLToPath(new URL("./killed-run.js", import.meta.url)), file, source], { stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data");
  await pause(300);
  assert.throws(() => new WorkflowStore(file), refused("in_use"));
  child.kill("SIGKILL");
  await once(child, "exit");
  await during(file, async (store) => {
    assert.deepEqual(store.unfinished(), [{ run: "killed", workflow: source, input: {} }]);
    const { calls, model } = countingModel();
    const continued = Date.now();
    const [{ workflow, input, run }] = store.unfinished();
    assert.deepEqual((await execute(store, workflow, { model }, input, run)).output, { waited: true });
    assert.equal(calls.length, 0);
    // The wait ends when it would have ended, not three seconds after the restart.
    assert.ok(Date.now() - started >= 3000);
    assert.ok(Date.now() - continued < 2900);
  });
});

test("closing lets a running call finish, starts nothing new and stops a wait", SOON, async (context) => {
  const file = await newFile(context);
  const calls: Json[] = [];
  let started = () => {};
  let answer = () => {};
  const called = new Promise<void>((resolve) => { started = resolve; });
  const allowed = new Promise<void>((resolve) => { answer = resolve; });
  const model = { complete: async (prompt: Json) => {
    calls.push(prompt);
    started();
    await allowed;
    return { said: prompt };
  } };
  const source = definition([{ f: { fork: { branches: [
    { call: { do: [{ one: { call: LLM, with: { ask: 1 } } }, { two: { call: LLM, with: { ask: 2 } } }] } }, { rest: { wait: { milliseconds: 400 } } },
  ] } } }]);
  const store = new WorkflowStore(file);
  const stopped = assert.rejects(execute(store, source, { model }), refused("stopped"));
  await called;
  await assert.rejects(execute(store, source, { model }), refused("in_use"));
  const closed = Promise.all([store.close(), store.close()]);
  await pause(50);
  answer();
  await Promise.all([closed, stopped]);
  assert.deepEqual(calls, [{ ask: 1 }]);
  await assert.rejects(execute(store, source, { model }), refused("stopped"));
  await during(file, async (next) => assert.deepEqual((await execute(next, source, { model })).output, [{ said: { ask: 2 } }, {}]));
  assert.deepEqual(calls, [{ ask: 1 }, { ask: 2 }]);
});

test("time limits go on while no process has the run", SOON, async (context) => {
  const limit = { timeout: { after: { milliseconds: 1000 } } };
  const long = { wait: { seconds: 20 } };
  for (const [source, alone] of [
    [definition([BEGIN, { x: { ...long, ...limit } }]), definition([{ skip: { set: { x: 1 }, if: "${ false }" } }, { x: { ...long, ...limit } }])], [definition([BEGIN, { x: long }], limit), definition([{ x: long }], limit)],
  ]) {
    const file = await newFile(context);
    await interrupt(file, source);
    await pause(1000);
    const started = performance.now();
    const { model } = countingModel();
    const result = await during(file, (store) => outcome(execute(store, source, { model })));
    assert.ok(performance.now() - started < 900);
    assert.deepEqual(result, await outcome(executeLiteralWorkflow(alone, {})));
  }
});

test("a caller that gives up can continue the run", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ a: { call: LLM } }, { w: { wait: { milliseconds: 1500 } } }]);
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    let run: Promise<unknown> | undefined;
    const host = new StateGraph(Annotation.Root({ done: Annotation<unknown> })).addNode("run", async () => ({ done: await (run = execute(store, source, { model })) }))
      .addEdge(START, "run").addEdge("run", END).compile();
    await assert.rejects(host.invoke({}, { signal: AbortSignal.timeout(700) }));
    await assert.rejects(run!, refused("stopped"));
    assert.deepEqual((await execute(store, source, { model })).output, { said: {} });
  });
  assert.equal(calls.length, 1);
});

test("a call that ends after its caller gave up counts only if it has an answer", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ t: { try: [{ a: { call: LLM } }], catch: { do: [{ h: { set: { handled: true } } }] } } }]);
  await during(file, async (store) => {
    for (const [name, end, expected] of [
      ["answered", () => "late", { output: "late" }],
      ["stopped", () => { throw new ModelCallError("stopped"); }, { error: { code: "workflow_execution_error", message: "workflow action has an unresolved execution intent", details: { instance: "/do/0/t/try/0/a" } } }],
    ] as const) {
      const caller = new AbortController();
      let run: Promise<unknown> | undefined;
      const model = { complete: async (_: Json, { signal }: { signal: AbortSignal }) => {
        setImmediate(() => caller.abort());
        await new Promise((aborted) => { signal.addEventListener("abort", aborted); });
        return end();
      } };
      const host = new StateGraph(Annotation.Root({ done: Annotation<unknown> })).addNode("run", async () => ({ done: await (run = execute(store, source, { model }, {}, name)) }))
        .addEdge(START, "run").addEdge("run", END).compile();
      await assert.rejects(host.invoke({}, { signal: caller.signal }));
      await assert.rejects(run!, refused("stopped"));
      assert.deepEqual(await outcome(execute(store, source, countingModel(), {}, name)), expected);
    }
  });
});

test("a started child workflow cannot change while its parent is unfinished", SOON, async (context) => {
  const file = await newFile(context);
  const child = (milliseconds: number) => definition([{ w: { wait: { milliseconds } } }], {}, "child");
  const source = definition([BEGIN, { c: { try: [{ d: { run: { workflow: { namespace: "tests", name: "child", version: "latest" } } } }], catch: { errors: { with: { status: 500 } } } } }]);
  await interrupt(file, source, { workflows: [child(20_000)] });
  assert.deepEqual(await during(file, (next) => outcome(execute(next, source, { workflows: [child(1)], model: countingModel().model }))), {
    error: { code: "workflow_execution_error", message: "recorded child workflow reference changed", details: { instance: "/do/1/c/try/0/d" } },
  });
});

test("data that looks like a LangChain object stays data", async (context) => {
  const file = await newFile(context);
  const input = { lc: 1, type: "constructor", id: ["langchain_core", "messages", "HumanMessage"], kwargs: { content: "x" }, set: { lc: 2, type: "undefined" } };
  const source = definition([BEGIN, { a: { set: "${ . }" } }, { w: { wait: { milliseconds: 500 } } }]);
  await interrupt(file, source, {}, input);
  assert.deepEqual(await during(file, async (next) => (await execute(next, source, countingModel(), input)).output), input);
});

test("a file that cannot be used is refused and left as it was", async (context) => {
  const file = await newFile(context);
  await writeFile(file, "not a database, but long enough to look at".repeat(100));
  assert.throws(() => new WorkflowStore(file), refused("failed"));
  assert.equal((await stat(file)).size, 4200);
  for (const path of ["", "a\0b", undefined as unknown as string]) assert.throws(() => new WorkflowStore(path), TypeError);
  assert.throws(() => new WorkflowStore(join(file, "x")), refused("failed"));
  const foreign = `${file}-other`;
  const db = new DatabaseSync(foreign);
  db.exec("CREATE TABLE mine (a)");
  db.close();
  assert.throws(() => new WorkflowStore(foreign), refused("failed"));
  const again = new DatabaseSync(foreign);
  assert.deepEqual(again.prepare("SELECT name FROM sqlite_schema").all().map(({ name }) => name), ["mine"]);
  again.exec("DROP TABLE mine");
  again.close();
});

test("damaged records stop a run without ending it", SOON, async (context) => {
  const source = definition([BEGIN, { a: { set: { private: "detail" } } }, { w: { wait: { milliseconds: 500 } } }]);
  const { model } = countingModel();
  for (const damage of ["UPDATE records SET value = '{' WHERE kind = 'start'", "DELETE FROM checkpoints", "UPDATE checkpoints SET checkpoint = 'private'", "UPDATE runs SET identity = ''"]) {
    const file = await newFile(context);
    await interrupt(file, source);
    const db = new DatabaseSync(file);
    db.exec(damage);
    db.close();
    await during(file, async (next) => {
      await assert.rejects(execute(next, source, { model }), (error: Error) => refused("failed")(error) && error.message === "workflow storage failed", damage);
    });
    await during(file, (next) => assert.equal(next.unfinished().length, 1));
  }
});

test("a stored run needs a usable name and cannot require native events", async (context) => {
  await during(await newFile(context), async (store) => {
    const source = definition([{ a: { set: { x: 1 } } }]);
    for (const run of ["", "a\nb", "\ud800", "x".repeat(257), 1 as unknown as string]) await assert.rejects(execute(store, source, {}, {}, run), TypeError);
    const events = JSON.stringify({
      document: { dsl: "1.0.3", namespace: "tests", name: "n", version: "1.0.0", metadata: { owa: { nativeExtensions: [{ name: "langgraph.streams", version: "1.0.0", required: true }] } } }, do: [{ a: { set: { x: 1 } } }],
    });
    await assert.rejects(execute(store, events, { onObservation: () => undefined }), { code: "unsupported_workflow_feature", reference: "/document/metadata/owa" });
    assert.deepEqual(store.unfinished(), []);
  });
});
