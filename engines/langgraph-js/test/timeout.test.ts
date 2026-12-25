import assert from "node:assert/strict";
import test from "node:test";

import { executeLiteralWorkflow, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";

// Waits in these workflows last 30 seconds, so a run that does not stop them fails here.
const SOON = { timeout: 15_000 };
const LLM = "llm:1.0.0@default";
const UNRESOLVED = "workflow action exceeded a deadline with an unresolved execution intent";
const set = { set: { o: 1 } };
const fail = { raise: { error: { type: "https://errors.test/x", status: 400, title: "T" } } };
const after = (milliseconds: number) => ({ after: { milliseconds } });
const guard = (attempt: unknown[], clause: object = {}) => ({ try: attempt, catch: { ...clause, do: [{ h: { set: { caught: "${ $error.message }" } } }] } });
const waiting = guard([{ r: fail }], { retry: { delay: { seconds: 30 } } });

function run(tasks: unknown[], options?: WorkflowOptions, workflow: object = {}) {
  const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "timeout", version: "1.0.0" }, do: tasks, ...workflow });
  return executeLiteralWorkflow(source, { n: 0 }, options);
}

async function failure(work: Promise<unknown>) {
  const error = await work.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict();
}

/** A model that answers after 30 seconds unless it is stopped. */
function slowModel() {
  const seen = { calls: 0, stopped: 0 };
  const complete = (_prompt: unknown, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    seen.calls++;
    const timer = setTimeout(() => reject(new Error("not stopped")), 30_000);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      seen.stopped++;
      reject(new Error("stopped"));
    });
  });
  return { seen, model: { complete } as WorkflowOptions["model"] };
}

test("durations that core does not accept are rejected before the run", async () => {
  const { seen, model } = slowModel();
  for (const value of ["P1Y", "P1W", "${ 1 }", { seconds: -1 }, { seconds: 10, minutes: -1 }, { days: Number.MAX_SAFE_INTEGER }]) {
    const before = { m: { call: LLM } };
    for (const [work, reference] of [
      [() => run([before, { a: { ...set, timeout: { after: value } } }], { model }), "/do/1/a/timeout"],
      [() => run([before], { model }, { timeout: { after: value } }), "/timeout"],
    ] as const) {
      assert.deepEqual(await failure(work()), {
        code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile", details: { reference },
      });
    }
  }
  assert.equal(seen.calls, 0);
});

test("a named timeout is unknown because `use` is not supported", async () => {
  const unknown = (reference: string) => ({ code: "workflow_semantic_error", message: "unknown reusable timeouts reference", details: { reference } });
  assert.deepEqual(await failure(run([{ a: { ...set, timeout: "slow" } }])), unknown("/do/0/a/timeout"));
  assert.deepEqual(await failure(run([{ a: set }], undefined, { timeout: "slow" })), unknown("/timeout"));
});

test("a call that outlasts any limit around it is stopped and fails the workflow", SOON, async () => {
  const call = { m: { call: LLM } };
  const retry = { retry: { limit: { attempt: { count: 3 } } } };
  for (const [tasks, workflow, instance] of [
    [[{ g: guard([{ m: { call: LLM, timeout: after(30) } }], retry) }], {}, "/do/0/g/try/0/m"],
    [[{ g: guard([{ d: { do: [call], timeout: after(30) } }], retry) }], {}, "/do/0/g/try/0/d/do/0/m"],
    [[{ g: guard([{ d: { do: [{ m: { call: LLM, timeout: { after: "PT20S" } } }], timeout: after(30) } }]) }], {}, "/do/0/g/try/0/d/do/0/m"],
    [[{ g: guard([{ d: { do: [{ m: { call: LLM, timeout: after(30) } }], timeout: { after: "PT20S" } } }]) }], {}, "/do/0/g/try/0/d/do/0/m"],
    [[{ g: guard([{ f: { fork: { branches: [call, { s: set }] }, timeout: after(30) } }]) }], {}, "/do/0/g/try/0/f/fork/branches/0/m"],
    [[{ g: guard([call]) }], { timeout: after(30) }, "/do/0/g/try/0/m"],
  ] as const) {
    const { seen, model } = slowModel();
    assert.deepEqual(await failure(run([...tasks], { model }, workflow)), { code: "workflow_execution_error", message: UNRESOLVED, details: { instance } });
    assert.deepEqual(seen, { calls: 1, stopped: 1 });
  }
});

test("a call that ended in time does not count as unresolved", SOON, async () => {
  const model = { complete: async () => "ok" } as WorkflowOptions["model"];
  const { output } = await run([{ g: guard([{ d: { do: [{ m: { call: LLM } }, { w: waiting }], timeout: after(300) } }]) }], { model });
  assert.deepEqual(output, { caught: "task d timed out" });
});

test("tasks do not start after their time is over, even while an expression blocks the timer", SOON, async () => {
  const { seen, model } = slowModel();
  const spin = { set: { v: "${ reduce range(300000) as $i (0; . + 1) }" } };
  const { output } = await run([{ g: guard([{ d: { do: [{ a: spin }, { m: { call: LLM } }], timeout: after(1) } }]) }], { model });
  assert.deepEqual(output, { caught: "task d timed out" });
  assert.equal(seen.calls, 0);
});

test("a time limit covers the result but not `output.as` and `export`", SOON, async () => {
  const slow = "${ reduce range(300000) as $i (0; . + 1) }";
  // The first task starts well within the limit; only its output is slow.
  const { output } = await run([{ a: { ...set, timeout: after(40), output: { as: { v: slow } }, export: { as: { w: slow } } } }]);
  assert.deepEqual(output, { v: 300_000 });
});

test("the time a workflow spends on its input counts", SOON, async () => {
  const work = run([{ a: set }], undefined, { timeout: after(200), input: { from: "${ reduce range(5000000) as $i (0; . + 1) }" } });
  assert.equal((await failure(work)).message, "workflow timed out");
});

test("the fields of a timeout error have the order of core", async () => {
  // LangGraph Python sorts them, so this cannot be a shared case.
  const keys = async (tasks: unknown[], clause: object = {}) => {
    const { output } = await run([{ g: { try: tasks, catch: { ...clause, do: [{ h: { set: { keys: "${ $error | keys_unsorted }" } } }] } } }]);
    return (output as { keys: string[] }).keys.join(" ");
  };
  assert.equal(await keys([{ a: { ...set, timeout: after(0) } }]), "code message task timeout_seconds instance type status title detail");
  assert.equal(await keys([{ r: fail }], { retry: { limit: { attempt: { count: 1, duration: { milliseconds: 0 } } } } }),
    "code message instance retry_attempt timeout_seconds type status title detail");
});

test("a very long limit is not a timer that fires at once", SOON, async () => {
  const { output } = await run([{ a: { ...guard([{ r: fail }], { retry: { delay: { milliseconds: 20 }, limit: { attempt: { count: 1 } } } }), timeout: { after: { days: 90 } } } }], undefined, { timeout: { after: "P90D" } });
  assert.deepEqual(output, { caught: "T" });
});
