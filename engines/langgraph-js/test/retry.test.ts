import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

import { compileRetry, MAX_TIMER_MS, retryDelay, RetryPolicyError, sleep } from "../src/retry.js";
import { executeLiteralWorkflow, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";

// Waits in these workflows last 30 seconds, so a run that does not stop them fails here.
const SOON = { timeout: 15_000 };
const LLM = "llm:1.0.0@default";
const fail = { raise: { error: { type: "https://errors.test/x", status: 400, title: "T" } } };
const count = { a: { set: { n: "${ .n + 1 }" } } };

function run(tasks: unknown[], options?: WorkflowOptions) {
  const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "retry", version: "1.0.0" }, do: tasks });
  return executeLiteralWorkflow(source, { n: 0 }, options);
}

function guard(attempt: unknown[], retry: unknown, handler: unknown = { set: { error: "${ $error }", n: "${ .n }" } }) {
  return { try: attempt, catch: { retry, do: [{ h: handler }] } };
}

/** The first attempt fails at once and the second reaches `task`, if `.n` starts two below `reach`. */
const second = (task: unknown, reach = 2) => [count, { r: { if: `\${ .n < ${reach} }`, ...fail } }, { s: task }];
const waiting = guard([{ r: fail }], { delay: { seconds: 30 } });

async function failure(work: Promise<unknown>) {
  const error = await work.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError);
  return error.asDict();
}

test("a retry policy keeps core's durations and limits", () => {
  const policy = compileRetry({
    delay: "P1DT2H3M4.5S", backoff: { linear: {} }, jitter: { from: { milliseconds: 5 }, to: { seconds: 1, milliseconds: 500 } },
    limit: { duration: { days: 1, hours: 1, minutes: 1 }, attempt: { count: 3, duration: "PT0.25S" } },
  });
  assert.deepEqual(policy, {
    count: 3, duration: 90_060, attemptDuration: 0.25, delay: 93_784.5, backoff: "linear", jitter: { from: 0.005, to: 1.5 },
  });
  assert.deepEqual(compileRetry({}), { delay: 0, backoff: "constant", jitter: { from: 0, to: 0 } });
  // A negative part is fine as long as the whole is not negative.
  assert.equal(compileRetry({ delay: { seconds: 2, milliseconds: -500 } }).delay, 1.5);
  for (const delay of [`P${"9".repeat(400)}D`, "P", "PT"]) assert.throws(() => compileRetry({ delay }), RetryPolicyError);
});

test("delays grow with the backoff and stay within the jitter", (context) => {
  const delays = (backoff: object) => [0, 1, 2, 3].map((retries) => retryDelay(compileRetry({ delay: { seconds: 2 }, backoff: backoff as never }), retries));
  assert.deepEqual(delays({ constant: {} }), [2, 2, 2, 2]);
  assert.deepEqual(delays({ linear: {} }), [2, 4, 6, 8]);
  assert.deepEqual(delays({ exponential: {} }), [2, 4, 8, 16]);
  const policy = compileRetry({ delay: { seconds: 2 }, jitter: { from: { seconds: 1 }, to: { seconds: 3 } } });
  for (const [draw, expected] of [[0, 3], [0.5, 4], [1, 5]]) {
    context.mock.method(Math, "random", () => draw);
    assert.equal(retryDelay(policy, 0), expected);
  }
});

test("a wait ends no sooner than asked and can be stopped", async () => {
  const started = performance.now();
  await sleep(0.02);
  assert.ok(performance.now() - started >= 20);
  // Node warns about a timer that is too long, and fires it at once.
  const warnings: Error[] = [];
  const warned = (warning: Error) => { warnings.push(warning); };
  process.on("warning", warned);
  const stop = new AbortController();
  const long = sleep((MAX_TIMER_MS / 1000) * 2, stop.signal).then(() => "ended", () => "stopped");
  assert.equal(await Promise.race([long, pause(20, "waiting")]), "waiting");
  stop.abort();
  assert.equal(await long, "stopped");
  process.off("warning", warned);
  assert.deepEqual(warnings, []);
});

test("a wait that is longer than one timer allows uses several", async (context) => {
  let now = 0;
  context.mock.method(performance, "now", () => now);
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let ended = false;
  const wait = sleep((MAX_TIMER_MS * 2 + 5) / 1000).then(() => { ended = true; });
  const seen: boolean[] = [];
  for (const step of [MAX_TIMER_MS - 1, 1, MAX_TIMER_MS, 6]) {
    now += step;
    context.mock.timers.tick(step);
    await new Promise((resolve) => setImmediate(resolve));
    seen.push(ended);
  }
  assert.deepEqual(seen, [false, false, false, true]);
  await wait;
});

test("policies that core refuses reject before execution", async () => {
  const semantic = (message: string) => ({ code: "workflow_semantic_error", message, details: {} });
  const rows: [unknown, unknown][] = [
    [{ limit: { attempt: { count: -1 } } }, semantic("retry count must be a nonnegative integer")],
    [{ delay: { milliseconds: -1 } }, semantic("retry durations must be finite and nonnegative")],
    [{ jitter: { from: { seconds: 2 }, to: { seconds: 1 } } }, semantic("retry jitter lower bound must not exceed its upper bound")],
    ...["P1Y", "P0M", "P1W", "${ .n }"].map((delay): [unknown, unknown] => [{ delay }, semantic(`invalid duration: ${delay}`)]),
    ["named", { code: "workflow_semantic_error", message: "unknown reusable retries reference", details: { reference: "/do/0/g/catch/retry" } }],
    [{ when: "${ $output }" }, { code: "expression_error", message: "invalid jq expression", details: { reference: "/do/0/g/catch/retry/when" } }],
    [{ exceptWhen: "${ $event }" }, {
      code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile",
      details: { reference: "/do/0/g/catch/retry/exceptWhen" },
    }],
  ];
  for (const [retry, expected] of rows) assert.deepEqual(await failure(run([{ g: guard([{ r: fail }], retry) }])), expected);
});

test("retries without a limit stop at the step limit, which no handler catches", SOON, async () => {
  const { code, message } = await failure(run([{ o: { try: [{ g: guard([{ r: fail }], {}) }], catch: { do: [{ h: { set: { v: 1 } } }] } } }]));
  assert.deepEqual([code, message], ["workflow_execution_error", "workflow step limit exceeded"]);
});

test("a retry that takes too long is stopped and keeps the state it reached", SOON, async () => {
  const { output } = await run([{ g: guard(second(waiting), { limit: { attempt: { count: 1, duration: { milliseconds: 60 } } } }) }]);
  assert.deepEqual(output, {
    n: 2,
    error: {
      code: "workflow_execution_error", message: "retry attempt timed out", instance: "/do/0/g", retry_attempt: 1, timeout_seconds: 0.06,
      type: "https://serverlessworkflow.io/spec/1.0.0/errors/timeout", status: 408, title: "workflow_execution_error", detail: "retry attempt timed out",
    },
  });
});

test("the total time ends a running retry and allows no other", SOON, async () => {
  const { output } = await run([{ g: guard(second(waiting), { limit: { duration: { milliseconds: 80 } } }) }]);
  const { error, n } = output as { error: Record<string, unknown>; n: number };
  assert.deepEqual([error.message, error.retry_attempt, n], ["retry attempt timed out", 1, 2]);
  assert.ok((error.timeout_seconds as number) <= 0.08);
});

test("a delay that would not end within the total time is not started", SOON, async () => {
  const { output } = await run([{ g: guard([count, { r: fail }], { delay: { seconds: 30 }, limit: { duration: { seconds: 20 } } }) }]);
  assert.equal((output as { n: number }).n, 1);
});

test("an expression that outlasts the time limit fails its retry", SOON, async () => {
  const slow = { set: { n: "${ reduce range(3000000) as $i (0; . + 1) }" } };
  const { output } = await run([{ g: guard(second(slow), { limit: { attempt: { count: 1, duration: { milliseconds: 5 } } } }) }]);
  assert.equal((output as { error: { message: string } }).error.message, "retry attempt timed out");
});

test("a call that is still running at the time limit is stopped, and nothing catches or repeats it", SOON, async () => {
  let calls = 0;
  let stopped = 0;
  const model = {
    complete(_prompt: unknown, { signal }: { signal: AbortSignal }) {
      calls++;
      return new Promise((_, reject) => signal.addEventListener("abort", () => { stopped++; reject(new Error("stopped")); }));
    },
  };
  // The inner limit is far away; the outer one passes while the inner retry waits for the model.
  const inner = guard(second({ call: LLM }, 4), { limit: { attempt: { duration: { seconds: 30 } } } });
  const limited = { limit: { attempt: { duration: { milliseconds: 60 } } } };
  for (const [tasks, at] of [
    [[{ g: guard(second({ call: LLM }), limited) }], "/do/0/g/try/2/s"],
    [[{ g: guard(second(inner), limited) }], "/do/0/g/try/2/s/try/2/s"],
    [[{ g: guard(second({ fork: { branches: [{ x: { set: { v: 1 } } }, { y: { call: LLM } }] } }), limited) }], "/do/0/g/try/2/s/fork/branches/1/y"],
  ] as const) {
    calls = stopped = 0;
    const guarded = [{ o: { try: tasks, catch: { do: [{ h: { set: { caught: true } } }] } } }];
    assert.deepEqual(await failure(run(guarded, { model })), {
      code: "workflow_execution_error", message: "workflow action exceeded a deadline with an unresolved execution intent",
      details: { instance: at.replace("/do/0/g", "/do/0/o/try/0/g") },
    });
    assert.deepEqual([calls, stopped], [1, 1]);
  }
});

test("aborting the calling graph ends the wait before a retry", SOON, async () => {
  const State = Annotation.Root({ done: Annotation<boolean> });
  const graph = new StateGraph(State)
    .addNode("call", async () => {
      await run([{ g: waiting }]);
      return { done: true };
    }).addEdge(START, "call").addEdge("call", END).compile();
  const stop = new AbortController();
  const started = performance.now();
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(graph.invoke({ done: false }, { signal: stop.signal }));
  assert.ok(performance.now() - started < 10_000);
});

test("a failing fork branch ends a sibling's wait before a retry", SOON, async () => {
  const branches = [{ w: waiting }, { f: { do: [{ s: { set: { n: 1 } } }, { r: fail }] } }];
  const { details } = await failure(run([{ f: { fork: { branches } } }]));
  assert.equal((details as { instance: string }).instance, "/do/0/f/fork/branches/1/f/do/1/r");
});
