import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { Json } from "../src/expressions.js";
import { WorkflowStore } from "../src/run-store.js";
import { WorkflowExecutionError } from "../src/workflow-execution.js";
import { BEGIN, countingModel, definition, during, execute, interrupt, LLM, newFile, outcome, refused } from "./stored-runs.js";

const SOON = { timeout: 30_000 };
/** The result of core's `test_late_event_does_not_resume_an_invocation_after_authorized_cancellation`. */
const CANCELLED = { error: { code: "invocation_cancelled", message: "invocation cancellation requested", details: {} } };
const LATER = { later: { call: LLM, with: { ask: "later" } } };

function left(file: string): Record<string, unknown> {
  const db = new DatabaseSync(file);
  const counts = Object.fromEntries(["records", "listeners", "checkpoints", "writes"].map((table) => [table, db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n]));
  db.close();
  return counts;
}
const NOTHING = { records: 0, listeners: 0, checkpoints: 0, writes: 0 };

const LONG = { wait: { seconds: 20 } };
const HELD = { call: LLM, with: { ask: "held" } };
const WORKFLOW = { workflow: { namespace: "tests", name: "child", version: "1.0.0" } };
for (const [name, tasks, asked] of [
  ["waits", [BEGIN, { w: LONG }, LATER], []],
  ["listens", [BEGIN, { l: { listen: { to: { one: { with: { type: "late" } } } } } }, LATER], []],
  ["waits to try again", [{ t: { try: [{ r: { raise: { error: { type: "about:blank", status: 500 } } } }], catch: { retry: { delay: { seconds: 20 }, limit: { attempt: { count: 3 } } } } } }, LATER], undefined],
  ["calls a model", [BEGIN, { h: HELD }, LATER], ["held"]],
  ["has a catch and a time limit", [BEGIN, { t: { try: [{ h: HELD }], catch: { do: [LATER] }, timeout: { after: { seconds: 20 } } } }, LATER], ["held"]],
  ["has branches", [BEGIN, { f: { fork: { branches: [{ h: HELD }, { w: LONG }, { r: { run: WORKFLOW } }] } } }, LATER], ["held"]],
  ["has competing branches", [BEGIN, { f: { fork: { compete: true, branches: [{ h: HELD }, { w: LONG }] } } }, LATER], ["held"]],
] as const) {
  test(`a run that ${name} can be cancelled for good`, SOON, async (context) => {
    const file = await newFile(context);
    const source = definition([...tasks]);
    const { calls, model } = countingModel();
    const options = { model, workflows: [definition([{ w: LONG }], {}, "child")] };
    await during(file, async (store) => {
      const run = outcome(execute(store, source, options));
      while (store.unfinished().length === 0) await pause(5);
      await pause(300);
      const started = performance.now();
      assert.equal(store.cancel("r"), true);
      // It is stored at once, though the run has not stopped yet.
      assert.deepEqual(store.unfinished(), []);
      assert.equal(store.cancel("r"), false);
      assert.throws(() => store.forget("r"), refused("in_use"));
      assert.deepEqual(await run, CANCELLED);
      assert.ok(performance.now() - started < 1000);
      store.receive({ type: "late" });
      assert.deepEqual(await outcome(execute(store, source, options)), CANCELLED);
    });
    if (asked !== undefined) assert.deepEqual(calls, [{}, ...asked.map((ask) => ({ ask }))]);
    assert.deepEqual(left(file), NOTHING);
    await during(file, async (store) => {
      assert.deepEqual(store.unfinished(), []);
      assert.deepEqual(await outcome(execute(store, source, options)), CANCELLED);
      await assert.rejects(execute(store, definition([LATER]), options), refused("conflict"));
      store.forget("r");
      assert.deepEqual(await outcome(execute(store, definition([{ s: { set: { x: 1 } } }]))), { output: { x: 1 } });
    });
    assert.ok(!JSON.stringify(calls).includes("later"));
  });
}

test("a run that no process has can be cancelled", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([BEGIN, { w: LONG }, LATER]);
  await interrupt(file, source);
  assert.notDeepEqual(left(file), NOTHING);
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    assert.equal(store.cancel("other"), false);
    assert.equal(store.cancel("r"), true);
  });
  assert.deepEqual(left(file), NOTHING);
  assert.deepEqual(await during(file, (store) => outcome(execute(store, source, { model }))), CANCELLED);
  assert.deepEqual(calls, []);
});

test("cancelling does not change a run that has ended, or another one", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ a: { call: LLM } }, { w: { wait: { milliseconds: 300 } } }]);
  const { model } = countingModel();
  await during(file, async (store) => {
    const runs = ["a", "ab", "a\u00e9"].map((name) => outcome(execute(store, source, { model }, {}, name)));
    while (store.unfinished().length < 3) await pause(5);
    assert.equal(store.cancel("a"), true);
    assert.deepEqual(await Promise.all(runs), [CANCELLED, { output: { said: {} } }, { output: { said: {} } }]);
    assert.equal(store.cancel("ab"), false);
    assert.deepEqual(await outcome(execute(store, source, { model }, {}, "ab")), { output: { said: {} } });
  });
  const closed = new WorkflowStore(file);
  await closed.close();
  assert.throws(() => closed.cancel("ab"), refused("stopped"));
});

test("a run that ends while it is cancelled is cancelled", SOON, async (context) => {
  const file = await newFile(context);
  for (const [name, end] of [["answers", () => "last"], ["fails", () => { throw new Error("last"); }]] as const) {
    for (const tasks of [[{ a: { call: LLM } }], [{ a: { call: LLM } }, LATER]]) {
      await during(file, async (store) => {
        const calls: Json[] = [];
        const model = { complete: async (prompt: Json) => {
          calls.push(prompt);
          store.cancel(name + tasks.length);
          return end();
        } };
        assert.deepEqual(await outcome(execute(store, definition(tasks), { model }, {}, name + tasks.length)), CANCELLED);
        assert.deepEqual(calls, [{}]);
      });
      assert.deepEqual(left(file), NOTHING);
    }
  }
});

test("a listener that was cancelled does not keep events", SOON, async (context) => {
  const file = await newFile(context);
  await during(file, async (store) => {
    const run = outcome(execute(store, definition([{ l: { listen: { to: { one: { with: { type: "x" } } } } } }])));
    while (store.unfinished().length < 1) await pause(5);
    await pause(100);
    assert.equal(store.cancel("r"), true);
    await run;
    store.receive({ type: "x", source: "urn:s", id: "1", data: 1 });
    store.forgetEvents(new Date(Date.now() + 1000));
    // Otherwise this would be a known event with other content.
    store.receive({ type: "x", source: "urn:s", id: "1", data: 2 });
  });
});

test("what a cancelled run left behind is removed when the file is opened", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([BEGIN, { w: LONG }, { s: { set: { done: true } } }]);
  await interrupt(file, source);
  const kept = left(file);
  const db = new DatabaseSync(file);
  db.exec("INSERT INTO runs (run, fingerprint, workflow, input, identity, outcome, root, depth) VALUES ('gone', 'f', 'w', '{}', '{}', '{}', 'r', 0)");
  db.exec("INSERT INTO records VALUES ('gone', 'p', 'k', 'w', '1'); INSERT INTO listeners VALUES ('gone', 'p', 'anonymous', 1)");
  db.exec("INSERT INTO checkpoints VALUES ('gone' || char(10) || 'r', '', '1', NULL, '1', '1'); INSERT INTO writes VALUES ('gone' || char(10) || 'p', '', '1', 't', 0, '', 'c', '1')");
  db.close();
  await during(file, (store) => assert.equal(store.unfinished().length, 1));
  assert.deepEqual(left(file), kept);
});

test("a cancelled run is an error that a program can tell from others", async (context) => {
  await during(await newFile(context), async (store) => {
    const run = execute(store, definition([{ w: LONG }]));
    while (!store.cancel("r")) await pause(5);
    await assert.rejects(run, (error) => error instanceof WorkflowExecutionError && error.code === "invocation_cancelled");
  });
});
