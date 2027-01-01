import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";

import { Annotation, END, getConfig, START, StateGraph } from "@langchain/langgraph";

import { ModelCallError, type WorkflowModel } from "../src/model-call.js";
import type { Observation } from "../src/native-streams.js";
import {
  executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError, type WorkflowOptions,
} from "../src/workflow-execution.js";
import { actingHost, type ModelScript, readFixture, scriptedModel, scriptedTools, type ToolScript } from "./scripted-host.js";
import { recordingEvents } from "./event-host.js";

type Event = [mode: string, scope: string, task: string | null, data: unknown];
type Run = {
  id: string; acting?: boolean; extensions: string[]; declared?: unknown[]; workflow?: object; workflows?: object[]; tasks: unknown[]; input: unknown;
  model?: ModelScript; tools?: ToolScript; events: Event[]; output?: unknown; error?: unknown;
};
type Declaration = { id: string; owa: unknown; error?: unknown; observed?: boolean };
type Literal = { id: string; workflow?: object; tasks: unknown[]; input?: unknown; expected: unknown };

const fixture = await readFixture<{ runs: Run[]; declarations: Declaration[] }>("javascript-native-streams.json");
const ALL = ["streams", "streams.tasks", "streams.messages"];
const LLM = { call: "llm:1.0.0@default" };
const CUSTOM = "langgraph.streams.custom@1.0.0";
const SOON = { timeout: 15_000 };

/** `streams.tasks` requires `langgraph.streams.tasks@1.0.0`; a final `?` makes the declaration optional. */
function extensions(names: readonly string[]) {
  return { nativeExtensions: names.map((name) => ({
    name: `langgraph.${name.replace("?", "")}`, version: "1.0.0", required: !name.endsWith("?"),
  })) };
}

function workflow(tasks: unknown[], owa?: unknown, fields: object = {}): string {
  const document = { dsl: "1.0.3", namespace: "tests", name: "native-streams", version: "1.0.0" };
  return JSON.stringify({ document: owa === undefined ? document : { ...document, metadata: { owa } }, do: tasks, ...fields });
}

/** Collects events as the fixture writes them: the messages of a run are numbered in order. */
function recorder() {
  const events: Event[] = [];
  const messages = new Map<string, number>();
  const calls = new Map<string, number>();
  const onObservation = (event: Observation) => {
    let data: unknown = event.data;
    if (event.mode === "tasks") data = event.data.status;
    if (event.mode === "messages") {
      assert.match(event.data.message, /^[0-9a-f]{32}$/);
      if (!messages.has(event.data.message)) messages.set(event.data.message, messages.size);
      data = { ...event.data, message: messages.get(event.data.message) };
    }
    if (event.mode === "tools") {
      assert.match(event.data.call, /^[0-9a-f]{32}$/);
      if (!calls.has(event.data.call)) calls.set(event.data.call, calls.size);
      data = { ...event.data, call: calls.get(event.data.call) };
    }
    events.push([event.mode, event.scope, event.task_reference, data]);
  };
  return { events, onObservation };
}

async function settle(run: Promise<{ output: unknown }>): Promise<{ output?: unknown; error?: unknown }> {
  try {
    return { output: (await run).output };
  } catch (error) {
    assert.ok(error instanceof WorkflowExecutionError, String(error));
    return { error: error.asDict() };
  }
}

const hostOf = (run: Run): WorkflowOptions => ({
  ...(run.acting ? actingHost().options : { model: scriptedModel(run.model ?? {}), agentTools: scriptedTools(run.tools) }),
  workflows: run.workflows?.map((child) => JSON.stringify(child)),
  events: recordingEvents().events,
});

for (const run of fixture.runs) {
  test(`native events match shared fixture: ${run.id}`, SOON, async () => {
    const { events, onObservation } = recorder();
    const expected = run.error === undefined ? { output: run.output } : { error: run.error };
    const declared = run.declared === undefined ? {} : { nativeExtensionData: { [CUSTOM]: { events: run.declared } } };
    const source = workflow(run.tasks, { ...extensions(run.extensions), ...declared }, run.workflow);
    assert.deepEqual(await settle(executeLiteralWorkflow(source, run.input, { ...hostOf(run), onObservation })), expected);
    // Branches of a fork run at the same time, so only the order within a scope is fixed.
    const forked = run.events.some(([, scope]) => scope.includes("/fork/"));
    const byScope = (all: Event[]) => [...new Set(all.map(([, scope]) => scope))].sort().map((at) => all.filter(([, scope]) => scope === at));
    assert.deepEqual(forked ? byScope(events) : events, forked ? byScope(run.events) : run.events);
    assert.deepEqual(await settle(executeLiteralWorkflow(workflow(run.tasks, undefined, run.workflow), run.input, hostOf(run))), expected);
  });
}

test("extension declarations match shared fixtures", async () => {
  for (const { id, owa, ...expected } of fixture.declarations) {
    const { events, onObservation } = recorder();
    const { output, error } = await settle(executeLiteralWorkflow(workflow([{ a: { set: { x: 1 } } }], owa), { n: 1 }, { onObservation }));
    assert.deepEqual(error, expected.error, id);
    if (error === undefined) assert.deepEqual({ output, observed: events.length > 0 }, { output: { x: 1 }, observed: expected.observed }, id);
    else assert.deepEqual(events, [], id);
  }
});

test("a workflow that requires events is rejected without an observer, as on an engine without them", async () => {
  const prompts: unknown[] = [];
  const model = scriptedModel({ responses: ["unused"] }, prompts);
  assert.deepEqual(await settle(executeLiteralWorkflow(workflow([{ t: LLM }], extensions(ALL)), {}, { model })), { error: {
    code: "unsupported_workflow_feature", message: "required native workflow extension is not supported by the selected engine",
    details: { extension: "langgraph.streams@1.0.0" },
  } });
  assert.deepEqual(prompts, []);
  const optional = extensions(ALL.map((name) => `${name}?`));
  assert.deepEqual(await settle(executeLiteralWorkflow(workflow([{ t: LLM }], optional), {}, { model })), { output: "unused" });
});

test("data for an extension which only the Python engine has is outside this profile", async () => {
  const owa = { ...extensions(ALL), nativeExtensionData: { "langgraph.channels@1.0.0": { channels: [], reads: [] } } };
  assert.deepEqual(await settle(executeLiteralWorkflow(workflow([{ t: LLM }], owa), {}, { onObservation: () => assert.fail("no run") })), { error: {
    code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile",
    details: { reference: "/document/metadata/owa" },
  } });
  await assert.rejects(executeLiteralWorkflow(workflow([{ t: LLM }]), {}, { onObservation: {} as never }),
    { name: "TypeError", message: "onObservation must be a function" });
  const { nativeExtensions, nativeExtensionsRequire } = literalExecutionCapabilities();
  assert.deepEqual({ nativeExtensions, nativeExtensionsRequire }, {
    nativeExtensions: ["langgraph.streams@1.0.0", CUSTOM, "langgraph.streams.messages@1.0.0", "langgraph.streams.tasks@1.0.0", "langgraph.streams.tools@1.0.0"],
    nativeExtensionsRequire: "host_observer",
  });
});

test("an observer that changes a declared event does not change the run or a later event", async () => {
  const seen: unknown[] = [];
  const owa = { ...extensions(["streams", "streams.custom"]), nativeExtensionData: { [CUSTOM]: { events: [
    { task: "/do/0", name: "literal", data: { literal: { list: [1] } } }, { task: "/do/0", name: "result", data: { from: "task_output" } },
  ] } } };
  const tasks = [{ a: { set: { n: "${ .n + 1 }", list: [1] } } }, { again: { switch: [{ more: { when: "${ .n < 3 }", then: "a" } }, { done: { then: "end" } }] } }];
  const outcome = await settle(executeLiteralWorkflow(workflow(tasks, owa), { n: 1 }, { onObservation: (event) => {
    if (event.mode !== "custom") return;
    const { name, data } = event.data as { name: string; data: { list: number[] } };
    seen.push([name, structuredClone(data)]);
    data.list.push(2);
  } }));
  assert.deepEqual(outcome, { output: { n: 3, list: [1] } });
  assert.deepEqual(seen, [["literal", { list: [1] }], ["result", { n: 2, list: [1] }], ["literal", { list: [1] }], ["result", { n: 3, list: [1] }]]);
});

test("observing a run does not change its outcome", async () => {
  const outputs = await readFixture<Literal[]>("javascript-literal-execution.json");
  const faults = await readFixture<Literal[]>("javascript-literal-faults.json");
  for (const { id, tasks, input = {}, workflow: fields, expected } of [...outputs, ...faults]) {
    const { events, onObservation } = recorder();
    const outcome = await settle(executeLiteralWorkflow(workflow(tasks, extensions(ALL), fields), input, { onObservation }));
    assert.deepEqual(outcome.error ?? outcome.output, expected, id);
    // Every event has arrived when the run settles. Only the workflow's own schemas can fail after the last task.
    // As in LangGraph Python, a workflow whose time is over reports no end of the tasks it stopped.
    const last = events.at(-1);
    if (last !== undefined && !JSON.stringify(outcome.error ?? null).includes("workflow timed out")) assert.ok(last[1] === "/do" && (last[0] === "values" || last[3] === "faulted"), id);
  }
});

test("text reaches the observer while the model is still writing, and only then", SOON, async () => {
  const { events, onObservation } = recorder();
  const texts = () => events.filter(([mode]) => mode === "messages").map(([, , , data]) => data);
  const calls: { options: string[]; seen: unknown[] }[] = [];
  let publishEarlier: ((text: string) => void) | undefined;
  const model: WorkflowModel = { async complete(_, options) {
    const publish = options.publishText!;
    publishEarlier?.("too late");
    publish("one ");
    publish("");
    publish(5 as never);
    publish("two");
    while (texts().length < 2 * (calls.length + 1)) await new Promise(setImmediate);
    calls.push({ options: Object.keys(options).sort(), seen: structuredClone(texts().slice(-2)) });
    publishEarlier = publish;
    return { content: "one two" };
  } };
  const twice = [{ a: LLM }, { b: { ...LLM, output: { as: "${ .content }" } } }];
  assert.deepEqual(await settle(executeLiteralWorkflow(workflow(twice, extensions(ALL)), {}, { model, onObservation })), { output: "one two" });
  publishEarlier!("after the run");
  await new Promise(setImmediate);
  const parts = (message: number) => [{ message, index: 0, text: "one " }, { message, index: 1, text: "two" }];
  assert.deepEqual(calls, [0, 1].map((message) => ({ options: ["publishText", "signal"], seen: parts(message) })));
  assert.deepEqual(texts(), [...parts(0), ...parts(1)]);
});

test("a model is asked to publish text only when the run reports messages", async () => {
  const seen: string[][] = [];
  const model: WorkflowModel = { async complete(_, options) {
    seen.push(Object.keys(options).sort());
    return "answer";
  } };
  for (const names of [ALL, ALL.slice(0, 2), ["streams", "streams.messages?"], []]) {
    const source = workflow([{ t: LLM }], extensions(names));
    assert.deepEqual(await settle(executeLiteralWorkflow(source, {}, { model, onObservation: () => undefined })), { output: "answer" });
  }
  assert.deepEqual(seen, [["publishText", "signal"], ["signal"], ["signal"], ["signal"]]);
});

test("text that comes after a call was given up is not reported", SOON, async () => {
  const reports = async (tasks: unknown[], modelTimeoutMs?: number) => {
    const { events, onObservation } = recorder();
    let ended: () => void = () => undefined;
    const end = new Promise<void>((resolve) => { ended = resolve; });
    let held = false;
    const model: WorkflowModel = { async complete(prompt, { signal, publishText }) {
      if ((prompt as { act?: string }).act === "fail") {
        while (!held) await new Promise(setImmediate);
        throw new ModelCallError("controlled failure");
      }
      publishText!("before");
      held = true;
      return new Promise((answer) => signal.addEventListener("abort", () => {
        publishText!("after");
        answer("whole answer");
        ended();
      }));
    } };
    await settle(executeLiteralWorkflow(workflow(tasks, extensions(ALL)), {}, { model, onObservation, modelTimeoutMs }));
    await end;
    return events.filter(([mode]) => mode === "messages").map(([, , , data]) => (data as { text: string }).text);
  };
  assert.deepEqual(await reports([{ t: LLM }], 50), ["before"]);
  assert.deepEqual(await reports([{ f: { fork: { branches: [{ a: LLM }, { b: { ...LLM, with: { act: "fail" } } }] } } }]), ["before"]);
});

test("a tool event shows nothing that the tool got, returned or failed with", SOON, async () => {
  const request = { tool_call: { name: "lookup", arguments: { q: "private" } } };
  const agentTools = (invoke: () => Promise<unknown>) => [{ name: "lookup", invoke }];
  for (const [status, code, tool] of [
    ["completed", undefined, async () => "private"],
    ["faulted", "workflow_execution_error", async () => { throw new Error("private"); }],
    ["faulted", "workflow_execution_error", async () => new Promise(() => undefined)],
  ] as const) {
    const { events, onObservation } = recorder();
    const source = workflow([{ t: { call: "agent:1.0.0@default" } }], extensions(["streams", "streams.tools"]));
    const model = scriptedModel({ responses: [request, "done"] });
    const { error } = await settle(executeLiteralWorkflow(source, {}, { model, agentTools: agentTools(tool), toolTimeoutMs: 50, onObservation }));
    assert.equal((error as { code: string } | undefined)?.code, code);
    const calls = events.filter(([mode]) => mode === "tools");
    assert.deepEqual(calls.map(([, , , data]) => data), ["started", status].map((at) => ({ call: 0, tool: "lookup", status: at })));
  }
});

test("an observer that fails gets no more events and does not affect the run", async () => {
  const unhandled: unknown[] = [];
  const note = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", note);
  const source = workflow([{ a: { set: { n: 1 } } }, { b: { do: [{ c: { set: { n: "${ .n + 1 }" } } }] } }], extensions(ALL));
  let calls = 0;
  const fail = () => { if (++calls === 3) throw new Error("private observer detail"); };
  assert.deepEqual(await settle(executeLiteralWorkflow(source, {}, { onObservation: fail })), { output: { n: 2 } });
  assert.equal(calls, 3);
  calls = 0;
  assert.deepEqual(await settle(executeLiteralWorkflow(source, {}, { onObservation: async () => fail() })), { output: { n: 2 } });
  assert.ok(calls >= 3);
  await new Promise(setImmediate);
  process.off("unhandledRejection", note);
  assert.deepEqual(unhandled, []);
});

test("changing an event does not change the run", async () => {
  const source = workflow([{ a: { set: { list: [1] } } }, { b: { do: [{ c: { set: "${ . }" } }] } }], extensions(ALL));
  const input = { list: [0] };
  const { events, onObservation } = recorder();
  assert.deepEqual(await settle(executeLiteralWorkflow(source, input, { onObservation(event) {
    onObservation(structuredClone(event));
    (event.data as { list?: number[] }).list?.push(9);
  } })), { output: { list: [1] } });
  assert.deepEqual(input, { list: [0] });
  assert.ok(!JSON.stringify(events).includes("9"));
});

test("runs observed at the same time do not mix", async () => {
  const observed = await Promise.all([1, 2, 3].map(async (n) => {
    const { events, onObservation } = recorder();
    await executeLiteralWorkflow(workflow([{ a: { do: [{ b: { set: { n } } }] } }], extensions(ALL)), { n }, { onObservation });
    return events;
  }));
  assert.equal(new Set(observed.map((events) => JSON.stringify(events).replaceAll(/"n":\d/g, ""))).size, 1);
  for (const [index, events] of observed.entries()) {
    assert.deepEqual([...new Set(JSON.stringify(events).match(/"n":\d/g))], [`"n":${index + 1}`]);
  }
});

test("a run observed inside a host's graph reports only to its own observer", SOON, async () => {
  const request = new AsyncLocalStorage<string>();
  const contexts: unknown[] = [];
  const { events, onObservation } = recorder();
  const controller = new AbortController();
  const hostGraph = (action: () => Promise<unknown>) => new StateGraph(Annotation.Root({ output: Annotation<unknown> }))
    .addNode("step", async () => ({ output: await action() })).addEdge(START, "step").addEdge("step", END).compile();
  const source = workflow([{ a: { do: [{ b: { set: { private: true } } }] } }, { c: { set: { done: true } } }], extensions(ALL));
  const graph = hostGraph(async () => (await executeLiteralWorkflow(source, {}, { onObservation(event) {
    contexts.push([request.getStore(), getConfig()?.metadata?.langgraph_node]);
    onObservation(event);
  } })).output);
  const seen: unknown[] = [];
  await request.run("request-1", async () => {
    for await (const event of await graph.stream({}, { streamMode: ["values", "updates", "tasks", "custom"], subgraphs: true })) seen.push(event);
  });
  assert.ok(events.length > 0 && seen.length > 0 && !JSON.stringify(seen).includes("private"));
  assert.deepEqual([...new Set(contexts.map((context) => JSON.stringify(context)))], ['["request-1","step"]']);

  // Aborting the host's graph stops the run. The task it was in neither completes nor faults.
  let run: Promise<unknown> | undefined;
  const aborted = recorder();
  const model: WorkflowModel = { async complete(_, { signal }) {
    setImmediate(() => controller.abort());
    return new Promise((answer) => signal.addEventListener("abort", () => answer("late")));
  } };
  const calling = hostGraph(() => run = settle(executeLiteralWorkflow(
    workflow([{ g: { try: [{ t: LLM }], catch: { do: [{ h: LLM }] } } }], extensions(ALL)), {}, { model, onObservation: aborted.onObservation })));
  await assert.rejects(calling.invoke({}, { signal: controller.signal }));
  assert.deepEqual(await run, { error: {
    code: "workflow_execution_error", message: "native JavaScript workflow execution failed", details: { reference: "/do" },
  } });
  assert.deepEqual(aborted.events, [
    ["values", "/do", null, {}], ["tasks", "/do", "/do/0/g", "started"],
    ["values", "/do/0/g/try", null, {}], ["tasks", "/do/0/g/try", "/do/0/g/try/0/t", "started"],
  ]);
});
