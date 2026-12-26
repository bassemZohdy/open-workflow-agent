import assert from "node:assert/strict";
import type { RequestListener } from "node:http";
import { StatementSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import type { Json } from "../src/expressions.js";
import { executeLiteralWorkflow } from "../src/workflow-execution.js";
import { recordingEvents } from "./event-host.js";
import { serving } from "./http-server.js";
import { BEGIN, countingModel, definition, during, execute, interrupt, LLM, newFile, outcome, refused } from "./stored-runs.js";

// Every kind of task whose progress LangGraph does not know: races, retries, loops, limits, children and calls.
const EVERYTHING = definition([
  { first: { call: LLM, with: { ask: "first" }, export: { as: "${ {first: .said.ask} }" } } },
  { loop: { for: { in: "${ [1, 2] }", each: "n" }, do: [
    { again: { try: [{ asked: { call: LLM, with: { ask: "${ \"flaky \\($n)\" }" }, timeout: { after: { seconds: 20 } } } }], catch: { retry: { limit: { attempt: { count: 1 } } } } } },
  ] } },
  { caught: { try: [
    { once: { set: { reached: true } } },
    { broken: { call: LLM, with: { ask: "flaky, then caught" } } },
  ], catch: { as: "why", do: [{ handled: { call: LLM, with: { ask: "${ $why.detail }", had: "${ . }" } } }] } } },
  { race: { fork: { compete: true, branches: [
    { slow: { wait: { seconds: 20 } } },
    { quick: { do: [{ short: { wait: { milliseconds: 5 } } }, { won: { call: LLM, with: { ask: "race" } } }] } },
  ] } } },
  { both: { fork: { branches: [{ left: { call: LLM, with: { ask: "left" } } }, { right: { set: { right: "${ $context.first }" } } }] } } },
  { nested: { run: { workflow: { namespace: "tests", name: "child", version: "1.0.0", input: { from: "parent" } } } } },
  { tell: { emit: { event: { with: { type: "done", data: "${ . }" } } } } },
  { over: { try: [{ late: { wait: { seconds: 20 }, timeout: { after: { milliseconds: 5 } } } }], catch: { errors: { with: { status: 408 } } } } },
  { count: { set: { n: "${ (.n // 0) + 1 }" }, then: "next" } },
  { next: { switch: [{ more: { when: "${ .n < 3 }", then: "count" } }, { done: { then: "end" } }], output: { as: "${ {n: .n, first: $context.first} }" } } },
  { never: { call: LLM, with: { ask: "never" } } },
]);
const RETRIED = definition([{ all: { try: [{ again: { call: LLM, with: { ask: "flaky" } } }, { fails: { raise: { error: { type: "about:blank", status: 503 } } } }], catch: {
  retry: { delay: { milliseconds: 5 }, limit: { attempt: { count: 1 } } }, do: [{ gave: { call: LLM, with: { ask: "gave up" } } }],
} } }]);
// A task can fail after it has ended the workflow, and the failure is still caught.
const ENDED = definition([{ t: { try: [{ s: { switch: [{ all: { then: "end" } }], output: { as: "${ error(\"late\") }" } } }], catch: { do: [{ h: { set: { handled: true } } }] } } }, { after: { set: { after: true } } }]);
// The time is over while a child workflow runs, so what the child did is unknown.
const LATE = definition([{ c: { run: { workflow: { namespace: "tests", name: "child", version: "1.0.0", input: { from: 1 } } }, timeout: { after: { milliseconds: 150 } } } }]);
// The calls of branches that lose, or that another branch stops, are open for good and must not count later.
// The race must be over within the time limit, also on a slow machine.
const HELD = definition([
  { limited: { try: [{ all: { do: [
    { race: { fork: { compete: true, branches: [{ slow: { call: LLM, with: { ask: "held 1" } } }, { quick: { wait: { milliseconds: 5 } } }] } } },
    { long: { wait: { seconds: 20 } } },
  ], timeout: { after: { milliseconds: 600 } } } }], catch: { errors: { with: { status: 408 } } } } },
  { failing: { try: [{ both: { fork: { branches: [{ slow: { call: LLM, with: { ask: "held 2" } } }, { bad: { do: [{ w: { wait: { milliseconds: 5 } } }, { r: { raise: { error: { type: "about:blank", status: 503 } } } }] } }] } } }], catch: { do: [{ h: { call: LLM, with: { ask: "handled" } } }] } } },
  { ending: { fork: { branches: [{ slow: { call: LLM, with: { ask: "held 3" } } }, { last: { do: [{ w: { wait: { milliseconds: 5 } } }, { e: { set: { ended: true }, then: "end" } }] } }] } } },
  { never: { call: LLM, with: { ask: "never" } } },
]);
// Everything that a listener remembers: what it took, the ends of a strategy, correlations, and where it goes on.
const HEARD = definition([
  { hear: {
    listen: { to: { any: [{ with: { type: "part" }, correlate: { order: { from: "${ .data.order }" } } }], until: { all: [{ with: { type: "end" } }, { with: { type: "sure" } }] } } },
    foreach: { do: [{ ask: { call: LLM, with: { ask: "${ .n }" } } }], output: { as: "${ [$index, .said.ask] }" }, export: { as: "${ {sum: (($context | objects | .sum // 0) + $item.n)} }" } },
    output: { as: "${ {heard: ., sum: 0} }" }, export: { as: "${ $context + {heard} }" },
  } },
  { again: { try: [{ next: { listen: { to: { one: { with: { type: "more" } } } } } }, { first: { if: "${ .[0] == 1 }", raise: { error: { type: "about:blank", status: 503 } } } }], catch: { retry: { limit: { attempt: { count: 1 } } } } } },
  { none: { try: [{ quiet: { listen: { to: { one: { with: { type: "none" } } } }, timeout: { after: { milliseconds: 20 } } } }], catch: { errors: { with: { status: 408 } } } } },
  { both: { fork: { branches: [{ l: { listen: { to: { all: [{ with: { type: "more" } }, { with: { type: "last" } }] } } } }, { r: { listen: { to: { one: { with: { type: "last" } } }, read: "envelope" }, output: { as: "${ .[0].id }" } } }] } } },
  { sum: { set: { all: "${ [., $context] }" } } },
]);
const EVENTS: [string, Json][] = [
  ["part", { order: 1, n: 1 }], ["part", { order: 2, n: 2 }], ["end", null], ["other", 0], ["part", { order: 1, n: 3 }], ["end", 0], ["sure", 0],
  ["part", { order: 1, n: 4 }], ["more", 1], ["more", 2], ["last", 1], ["more", 3], ["last", 2],
];
const child = (milliseconds: number) => definition([{ ask: { call: LLM, with: { ask: "${ .from }" } } }, { rest: { wait: { milliseconds } } }], {}, "child");

/** Runs `work` in which only the first `writes` changes of the file succeed. */
async function failingAfter<T>(writes: number, work: () => Promise<T>): Promise<T> {
  const { run } = StatementSync.prototype;
  StatementSync.prototype.run = function (...values) {
    if (writes-- <= 0) throw new Error("controlled crash");
    return Reflect.apply(run, this, values) as ReturnType<StatementSync["run"]>;
  };
  try {
    return await work();
  } finally {
    StatementSync.prototype.run = run;
  }
}

for (const [name, source, step, rest] of [
  ["with every kind of task", EVERYTHING, 11, 5], ["with a retry", RETRIED, 2, 5], ["that ends before a caught failure", ENDED, 3, 5], ["that starts a workflow within a time limit", LATE, 3, 20_000],
  ["that stops the calls of other branches", HELD, 5, 5], ["that listens", HEARD, 7, 5],
] as const) {
  test(`a run ${name} continues from wherever it stopped, and never repeats a call`, { timeout: 100_000 }, async (context) => {
    const file = await newFile(context);
    const host = () => {
      const { calls, model } = countingModel();
      const { published, events } = recordingEvents();
      return { calls, published, options: { model, events, workflows: [child(rest)] } };
    };
    const reference = host();
    await during(file, (store) => EVENTS.forEach(([type, data], id) => { store.receive({ type, data, id: `${id}` }); }));
    const expected = source === HEARD ? await during(file, (store) => outcome(execute(store, source, reference.options, {}, "whole")))
      : await outcome(executeLiteralWorkflow(source, {}, reference.options));
    if (source === HEARD) assert.deepEqual(expected, { output: { all: [[[1, 3], "10"], { sum: 4, heard: [[0, 1], [1, 3]] }] } });
    for (let writes = 0; ; writes += step) {
      const run = `after ${writes} writes`;
      const { calls, published, options } = host();
      const stopped = await during(file, (store) => failingAfter(writes, () => outcome(execute(store, source, options, {}, run)).catch((error: unknown) => error)));
      if (!(stopped instanceof Error)) {
        assert.deepEqual(stopped, expected);
        assert.ok(writes > 15);
        break;
      }
      assert.ok(refused("failed")(stopped), String(stopped));
      const result = await during(file, (store) => outcome(execute(store, source, options, {}, run)));
      const texts = (list: Json[]) => list.map((call) => JSON.stringify(call)).sort();
      const left = texts(reference.calls);
      for (const call of texts(calls)) assert.equal(left.splice(left.indexOf(call) >>> 0, 1)[0], call, run);
      // The storage may have failed between a call and its answer.
      if (!isDeepStrictEqual(result, expected) && JSON.stringify(result).includes("unresolved execution intent")) assert.ok(published.length <= reference.published.length);
      else {
        assert.deepEqual(result, expected, run);
        assert.equal(published.length, reference.published.length);
        // On a slow machine a time limit may be over before the call was made.
        if (source !== LATE) assert.deepEqual(left.filter((call) => !call.includes("held")), [], run);
      }
    }
  });
}

test("what a `try` has decided stays decided", { timeout: 30_000 }, async (context) => {
  const raise = { raise: { error: { type: "about:blank", status: 503 } } };
  const handler = [{ w: { wait: { milliseconds: 500 } } }, { h: { set: { status: "${ $error.status }", attempt: "${ $error.retry_attempt }" } } }];
  const random = context.mock.method(Math, "random", () => 0.9);
  for (const [tasks, catches, expected] of [
    // The time of the failed task is over when its handler continues.
    [[{ a: { ...raise, timeout: { after: { milliseconds: 300 } } } }], {}, { status: 503, attempt: null }],
    // A retry that has started is not given up, but its time is over.
    [[{ a: { ...raise, if: "${ $error.status == 500 }" } }, { b: { wait: { seconds: 20 } } }], { retry: { limit: { duration: { milliseconds: 300 } } } }, { status: 408, attempt: 1 }],
    // The delay before a retry was too long. Another random delay would not have been.
    [[{ a: raise }], { retry: { delay: { seconds: 0 }, jitter: { from: { seconds: 0 }, to: { seconds: 20 } }, limit: { duration: { seconds: 10 } } } }, { status: 503, attempt: null }],
  ] as const) {
    const file = await newFile(context);
    const source = definition([BEGIN, { outer: {
      // This gives the first attempt an `$error` too.
      try: [{ first: { raise: { error: { type: "about:blank", status: 500 } } } }], catch: { do: [{ t: { try: tasks, catch: { ...catches, do: handler } } }] },
    } }]);
    random.mock.mockImplementation(() => 0.9);
    await interrupt(file, source);
    random.mock.mockImplementation(() => 0);
    await pause(400);
    assert.deepEqual(await during(file, (store) => outcome(execute(store, source, countingModel()))), { output: expected });
  }
});

test("a call that was running when the storage failed is not sent again and cannot be caught", { timeout: 30_000 }, async (context) => {
  const file = await newFile(context);
  const ask = { call: LLM, with: { ask: 1 } };
  const caught = (task: object) => definition([{ t: { try: [{ a: task }], catch: { retry: { limit: { attempt: { count: 3 } } }, do: [{ h: { set: { handled: true } } }] } } }]);
  const expected = (message: string) => ({ error: { code: "workflow_execution_error", message, details: { instance: "/do/0/t/try/0/a" } } });
  for (const [run, source, message] of [
    ["r", caught(ask), "workflow action has an unresolved execution intent"],
    // The answer may still be missing when the task's time is over.
    ["limited", caught({ ...ask, timeout: { after: { milliseconds: 800 } } }), "workflow action exceeded a deadline with an unresolved execution intent"],
  ]) {
    let calls = 0;
    await during(file, async (store) => {
      const { run: write } = StatementSync.prototype;
      const model = { complete: async () => {
        calls++;
        StatementSync.prototype.run = () => { throw new Error("controlled crash"); };
        return "lost";
      } };
      await assert.rejects(execute(store, source, { model }, {}, run), refused("failed")).finally(() => { StatementSync.prototype.run = write; });
    });
    await pause(800);
    const model = { complete: async () => { calls++; return "again"; } };
    assert.deepEqual(await during(file, (store) => outcome(execute(store, source, { model }, {}, run))), expected(message));
    assert.equal(calls, 1);
  }
});

test("an answer that came after its time limit does not count after a restart either", { timeout: 30_000 }, async (context) => {
  const file = await newFile(context);
  const source = definition([{ t: { try: [{ a: { call: LLM, timeout: { after: { milliseconds: 500 } } } }], catch: { do: [{ h: { set: { handled: true } } }] } } }]);
  const model = { complete: async (_: Json, { signal }: { signal: AbortSignal }) => {
    await new Promise((stopped) => { signal.addEventListener("abort", stopped); });
    return "late";
  } };
  const { run } = StatementSync.prototype;
  // Everything but the outcome of the run is stored.
  StatementSync.prototype.run = function (...values) {
    if (this.sourceSQL.startsWith("UPDATE runs")) throw new Error("controlled crash");
    return Reflect.apply(run, this, values) as ReturnType<StatementSync["run"]>;
  };
  await during(file, (store) => assert.rejects(execute(store, source, { model }), refused("failed")).finally(() => { StatementSync.prototype.run = run; }));
  const { calls, model: next } = countingModel();
  assert.deepEqual(await during(file, (store) => outcome(execute(store, source, { model: next }))), await outcome(executeLiteralWorkflow(source, {}, { model })));
  assert.deepEqual(calls, []);
});

test("a fork that was decided when the storage failed keeps its result", { timeout: 30_000 }, async (context) => {
  const file = await newFile(context);
  const slow = { slow: { call: LLM } };
  const after = (task: object) => ({ other: { do: [{ w: { wait: { milliseconds: 5 } } }, { t: task }] } });
  const limit = { timeout: { after: { milliseconds: 500 } } };
  for (const [run, tasks, expected] of [
    ["won", [{ f: { fork: { compete: true, branches: [slow, after({ set: { won: true } })] } } }], { won: true }],
    ["ended", [{ f: { fork: { branches: [slow, after({ set: { ended: true }, then: "end" })] } } }, { never: { set: { never: true } } }], { ended: true }],
    ["failed", [{ c: { try: [{ f: { fork: { branches: [slow, after({ raise: { error: { type: "about:blank", status: 503 } } })] } } }], catch: { errors: { with: { status: 503 } }, do: [{ h: { set: { handled: true } } }] } } }], { handled: true }],
    // The stopped call must not make a later time limit unresolved.
    ["limited", [{ c: { try: [{ d: { do: [{ f: { fork: { compete: true, branches: [slow, after({ set: { won: true } })] } } }, { long: { wait: { seconds: 20 } } }], ...limit } }], catch: { errors: { with: { status: 408 } }, do: [{ h: { set: { late: true } } }] } } }], { late: true }],
  ] as const) {
    const source = definition([...tasks]);
    const { run: write } = StatementSync.prototype;
    let calls = 0;
    const model = { complete: async (_: Json, { signal }: { signal: AbortSignal }) => {
      calls++;
      await new Promise((stopped) => { signal.addEventListener("abort", stopped); });
      StatementSync.prototype.run = () => { throw new Error("controlled crash"); };
      return "lost";
    } };
    await during(file, (store) => assert.rejects(execute(store, source, { model }, {}, run), refused("failed"))
      .finally(() => { StatementSync.prototype.run = write; }));
    assert.deepEqual(await during(file, (store) => outcome(execute(store, source, countingModel(), {}, run))), { output: expected }, run);
    assert.equal(calls, 1);
  }
});

test("the step limit counts the tasks from before a restart", { timeout: 60_000 }, async (context) => {
  const file = await newFile(context);
  const { published, events } = recordingEvents();
  const source = definition([{ e: { emit: { event: { with: { type: "tick" } } }, then: "e" } }]);
  await during(file, (store) => failingAfter(1500, () => assert.rejects(execute(store, source, { events }), refused("failed"))));
  assert.ok(published.length > 100 && published.length < 400, String(published.length));
  const before = published.length;
  const { error } = await during(file, (store) => outcome(execute(store, source, { events }))) as { error: { message: string } };
  // The storage may have failed after an event was published, but before that was noted.
  if (published.length === before) assert.match(error.message, /unresolved execution intent/);
  else assert.deepEqual([error.message, published.length], ["workflow step limit exceeded", 512]);
});

test("a request that was sent is never sent again, whatever its protocol", { timeout: 60_000 }, async (context) => {
  const file = await newFile(context);
  const requests: string[] = [];
  const listener: RequestListener = (request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); }).on("end", () => {
      requests.push(request.url!);
      const result = {
        "/a2a": { message: { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "hi" }] } }, "/mcp": { resultType: "complete", content: [{ type: "text", text: "hi" }] },
      }[request.url!];
      const answer = result !== undefined ? { jsonrpc: "2.0", id: (JSON.parse(body) as { id: Json }).id, result } : request.url !== "/spec" ? { done: request.url }
        : { openapi: "3.0.3", info: { title: "t", version: "1" }, paths: { "/pay": { post: { operationId: "pay", responses: { 200: { description: "ok" } } } } } };
      response.writeHead(request.url === "/broken" ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify(answer));
    });
  };
  await serving(listener, async (port) => {
    const at = (path: string) => `http://127.0.0.1:${port}${path}`;
    const source = definition([
      { a: { call: "http", with: { method: "post", endpoint: at("/http"), body: {} } } },
      { b: { try: [{ c: { call: "http", with: { method: "post", endpoint: at("/broken"), body: {} } } }], catch: { errors: { with: { status: 503 } } } } },
      { d: { call: "openapi", with: { document: { endpoint: at("/spec") }, operationId: "pay" } } },
      { e: { call: "mcp", with: { method: "tools/call", transport: { http: { endpoint: at("/mcp") } }, parameters: { name: "t" } } } },
      { f: { call: "a2a", with: { method: "message/send", server: at("/a2a"), parameters: { message: { parts: [{ text: "hello" }] } } } } },
    ]);
    const options = { http: { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true } };
    const expected = await outcome(executeLiteralWorkflow(source, {}, options));
    assert.deepEqual(requests, ["/http", "/broken", "/spec", "/pay", "/mcp", "/a2a"], JSON.stringify(expected));
    const cut = new Set<string>();
    for (let writes = 0; ; writes++) {
      const run = `after ${writes} writes`;
      requests.length = 0;
      const stopped = await during(file, (store) => failingAfter(writes, () => outcome(execute(store, source, options, {}, run)).catch((error: unknown) => error)));
      if (!(stopped instanceof Error)) break;
      assert.ok(refused("failed")(stopped), String(stopped));
      const result = await during(file, (store) => outcome(execute(store, source, options, {}, run))) as { error?: { details: { instance: string } } };
      // Reading the description of an API has no effect, so that may happen twice.
      const effects = requests.filter((path) => path !== "/spec");
      assert.equal(new Set(effects).size, effects.length, `${run}: ${requests}`);
      if (result.error === undefined) assert.deepEqual([result, effects.length], [expected, 5], run);
      else {
        assert.match(JSON.stringify(result), /workflow action has an unresolved execution intent/);
        cut.add(result.error.details.instance);
      }
    }
    // Every request was cut off from its answer once.
    assert.deepEqual([...cut].sort(), ["/do/0/a", "/do/1/b/try/0/c", "/do/2/d", "/do/3/e", "/do/4/f"]);
  });
});
