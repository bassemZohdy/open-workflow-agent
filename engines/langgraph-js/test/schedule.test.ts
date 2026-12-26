import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { Json } from "../src/expressions.js";
import { ModelCallError } from "../src/model-call.js";
import { WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, runSchedule, type ScheduleOptions, WorkflowExecutionError } from "../src/workflow-execution.js";
import { countingModel, definition, during, endings, failingAfter, LLM, newFile, refused } from "./stored-runs.js";

const SOON = { timeout: 30_000 };
const ASK = { ask: { call: LLM, with: { given: "${ . }" } } };
const ASK2 = { again: { call: LLM } };
const every = (milliseconds: number) => ({ schedule: { every: { milliseconds } } });
const after = (milliseconds: number) => ({ schedule: { after: { milliseconds } } });

type Ended = [string, unknown];

/** Follows a schedule and notes how its runs ended. */
function follow(store: WorkflowStore, source: string, options: Partial<ScheduleOptions> = {}, input: unknown = {}, schedule = "s") {
  const runs: Ended[] = [];
  const ended = runSchedule(source, input, {
    onRun: (run, outcome) => { runs.push([run, "error" in outcome ? outcome.error.code : outcome.output]); }, ...options, storage: { store, schedule },
  });
  return { runs, ended };
}

async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await pause(5);
}

/** The time stands still until the test moves it. Timers go on, so a schedule looks at it again after `CLOCK_INTERVAL` at the latest. */
function stopClock(context: TestContext, start: string): (to: string) => void {
  let now = Date.parse(start);
  context.mock.method(Date, "now", () => now);
  return (to) => { now = Date.parse(to); };
}

test("`every` starts runs at a fixed pace, also while others go on or after one has failed", SOON, async (context) => {
  const file = await newFile(context);
  const starts: number[] = [];
  const model = { complete: async (_: Json) => {
    starts.push(performance.now());
    if (starts.length === 1) await pause(700);
    if (starts.length === 2) throw new ModelCallError("controlled failure");
    return starts.length;
  } };
  await during(file, async (store) => {
    const begun = performance.now();
    const { runs, ended } = follow(store, definition([ASK], every(200)), { model }, { a: 1 });
    await until(() => runs.length >= 4);
    assert.equal(store.cancelSchedule("s"), true);
    assert.equal(store.cancelSchedule("s"), false);
    assert.deepEqual(await ended, { status: "cancelled" });
    assert.deepEqual(runs.slice(0, 3).map(([run]) => run), ["s/2", "s/3", "s/4"]);
    assert.equal(runs[0][1], "model_error");
    starts.slice(0, 4).forEach((start, index) => assert.ok(start - begun >= 200 * (index + 1) - 5, `${starts.map((time) => time - begun)}`));
    assert.deepEqual(await follow(store, definition([ASK], every(200)), { model }, { a: 1 }).ended, { status: "cancelled" });
  });
});

test("`after` waits for the end of a run, and ends with one that fails or is cancelled", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([ASK, { w: { wait: { milliseconds: 100 } } }], after(150));
  for (const [name, status, code] of [["failing", "faulted", "model_error"], ["cancelled", "cancelled", "invocation_cancelled"]] as const) {
    const starts: number[] = [];
    await during(file, async (store) => {
      const model = { complete: async (given: Json) => {
        starts.push(performance.now());
        if (starts.length === 3 && status === "faulted") throw new ModelCallError("controlled failure");
        if (starts.length === 3) store.cancel(`${name}/3`);
        return given;
      } };
      const { runs, ended } = follow(store, source, { model }, { n: 1 }, name);
      assert.deepEqual(await ended, { status });
      assert.deepEqual(runs, [[`${name}/1`, { given: { n: 1 } }], [`${name}/2`, { given: { n: 1 } }], [`${name}/3`, code]]);
      for (const index of [1, 2]) assert.ok(starts[index] - starts[index - 1] >= 245);
      assert.deepEqual(store.schedules(), []);
      assert.deepEqual(await follow(store, source, { model }, { n: 1 }, name).ended, { status });
    });
  }
});

test("a schedule goes on after a restart, and makes up for what it missed", SOON, async (context) => {
  const file = await newFile(context);
  const move = stopClock(context, "2026-03-28T23:50:00Z");
  const source = definition([ASK], { schedule: { cron: "0 * * * *" } });
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    const { ended } = follow(store, source, { model, timezone: "Europe/Berlin" });
    ended.catch(() => {});
    await until(() => store.schedules().length === 1);
    assert.deepEqual(store.schedules(), [{ schedule: "s", workflow: source, input: {}, timezone: "Europe/Berlin" }]);
    await store.close();
    await assert.rejects(ended, refused("stopped"));
  });
  assert.equal(calls.length, 0);
  // At 1:00 and 3:00, as there is no 2:00 on this day.
  move("2026-03-29T01:30:00Z");
  await during(file, async (store) => {
    const { runs } = follow(store, source, { model, timezone: "Europe/Berlin" });
    await until(() => runs.length === 2);
    await pause(100);
    assert.deepEqual(runs.map(([run]) => run).sort(), ["s/1", "s/2"]);
    assert.deepEqual(store.unfinished(), []);
    store.cancelSchedule("s");
  });
  assert.equal(calls.length, 2);
});

test("a schedule belongs to one workflow, input and time zone", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([ASK], every(60_000));
  const { model } = countingModel();
  await during(file, async (store) => {
    const { ended } = follow(store, source, { model });
    ended.catch(() => {});
    await until(() => store.schedules().length === 1);
    await assert.rejects(follow(store, source, { model }).ended, refused("in_use"));
    assert.throws(() => store.forgetSchedule("s"), refused("in_use"));
  });
  await during(file, async (store) => {
    await assert.rejects(follow(store, source, { model }, { x: 1 }).ended, refused("conflict"));
    await assert.rejects(follow(store, source, { model, timezone: "Asia/Dubai" }).ended, refused("conflict"));
    await assert.rejects(follow(store, definition([ASK], every(50)), { model }).ended, refused("conflict"));
    store.forgetSchedule("s");
    assert.equal(store.schedules().length, 1);
    // No process has it at the moment.
    assert.equal(store.cancelSchedule("s"), true);
    store.forgetSchedule("s");
    const { runs } = follow(store, definition([ASK], every(50)), { model });
    await until(() => runs.length > 0);
    store.cancelSchedule("s");
  });
});

test("runs that a schedule has started continue without repeating a call", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([ASK, { w: { wait: { milliseconds: 600 } } }, { again: { call: LLM, with: { second: true } } }], after(50));
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    const { ended } = follow(store, source, { model });
    ended.catch(() => {});
    await until(() => calls.length === 1);
    await pause(50);
    assert.deepEqual(store.unfinished(), []);
  });
  await during(file, async (store) => {
    const { runs } = follow(store, source, { model });
    await until(() => runs.length === 1);
    assert.deepEqual([runs, calls], [[["s/1", { said: { second: true } }]], [{ given: {} }, { second: true }]]);
    // The outcome stays, under the name of the run.
    assert.deepEqual((await executeLiteralWorkflow(source, {}, { model, storage: { store, run: "s/1" } })).output, { said: { second: true } });
    store.cancelSchedule("s");
  });
});

test("cancelling a schedule cancels all its runs, and no others", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ w: { wait: { seconds: 20 } } }, ASK], every(50));
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    const { runs, ended } = follow(store, source, { model });
    const other = executeLiteralWorkflow(definition([{ w: { wait: { milliseconds: 500 } } }]), {}, { storage: { store, run: "s0" } });
    await pause(300);
    assert.deepEqual(store.unfinished().map(({ run }) => run), ["s0"]);
    store.cancelSchedule("s");
    assert.deepEqual(await ended, { status: "cancelled" });
    assert.ok(runs.length >= 3 && runs.every(([, outcome]) => outcome === "invocation_cancelled"));
    assert.deepEqual((await other).output, {});
  });
  assert.deepEqual(calls, []);
});

test("a schedule that no process has can be cancelled with its runs", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([ASK, { w: { wait: { seconds: 20 } } }, ASK2], every(50));
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    follow(store, source, { model }).ended.catch(() => {});
    await until(() => calls.length === 1);
  });
  const started = calls.length;
  await during(file, async (store) => {
    assert.equal(store.cancelSchedule("s"), true);
    await assert.rejects(executeLiteralWorkflow(source, {}, { model, storage: { store, run: "s/1" } }), { code: "invocation_cancelled" });
    assert.deepEqual(await follow(store, source, { model }).ended, { status: "cancelled" });
  });
  assert.equal(calls.length, started);
});

test("at most 16 runs go on at once, and none is lost", SOON, async (context) => {
  const file = await newFile(context);
  const move = stopClock(context, "2026-01-01T00:00:00Z");
  const source = definition([ASK], every(1000));
  let [active, most, calls] = [0, 0, 0];
  const model = { complete: async () => {
    calls++;
    most = Math.max(most, ++active);
    await pause(30);
    active--;
    return null;
  } };
  await during(file, async (store) => {
    follow(store, source, { model }).ended.catch(() => {});
    await until(() => store.schedules().length === 1);
  });
  move("2026-01-01T00:00:40.5Z");
  await during(file, async (store) => {
    const { runs } = follow(store, source, { model });
    await until(() => runs.length === 40);
    await pause(100);
    store.cancelSchedule("s");
    assert.equal(new Set(runs.map(([run]) => run)).size, 40);
  });
  assert.deepEqual([most, calls], [16, 40]);
});

test("a name that a run already has is left out", SOON, async (context) => {
  await during(await newFile(context), async (store) => {
    await executeLiteralWorkflow(definition([{ s: { set: { mine: true } } }]), {}, { storage: { store, run: "s/1" } });
    const { runs } = follow(store, definition([{ s: { set: { mine: false } } }], every(50)));
    await until(() => runs.length > 0);
    assert.deepEqual(runs[0], ["s/2", { mine: false }]);
    store.cancelSchedule("s");
  });
});

test("a schedule that cannot be followed is refused before anything is stored", async (context) => {
  await during(await newFile(context), async (store) => {
    const tasks = [{ s: { set: { x: 1 } } }];
    await assert.rejects(follow(store, definition(tasks)).ended, { code: "workflow_semantic_error", message: "workflow schedule must be an object" });
    for (const [schedule, code, message, reference] of [
      [{}, "workflow_semantic_error", "schedule requires exactly one scheduling mode", "/schedule"],
      [{ every: { seconds: 1 }, cron: "* * * * *" }, "workflow_semantic_error", "schedule requires exactly one scheduling mode", "/schedule"],
      [{ every: { seconds: 0 } }, "workflow_semantic_error", "schedule duration must be greater than zero", "/schedule"],
      [{ after: "P1M" }, "workflow_semantic_error", "invalid duration: P1M", ""],
      [{ on: { all: [] } }, "unsupported_workflow_feature", "feature is outside the JavaScript literal execution profile", "/schedule/on"],
    ] as const) {
      const invalid = (error: unknown) => error instanceof WorkflowExecutionError && error.code === code && error.message === message && error.reference === reference;
      await assert.rejects(follow(store, definition(tasks, { schedule })).ended, invalid);
      await assert.rejects(executeLiteralWorkflow(definition(tasks, { schedule }), {}), invalid);
    }
    await assert.rejects(follow(store, definition(tasks, every(5)), { timezone: "Mars/Base" }).ended, RangeError);
    for (const name of ["", "a\nb", "x".repeat(240)]) await assert.rejects(follow(store, definition(tasks, every(5)), {}, {}, name).ended, TypeError);
    assert.deepEqual(store.schedules(), []);
    // Without its schedule the workflow runs once, now.
    assert.deepEqual((await executeLiteralWorkflow(definition(tasks, every(5)), {})).output, { x: 1 });
  });
});

const event = (type: string, id: number, data: Json = null, more: object = {}) => ({ type, id: `${id}`, source: "urn:tests", time: "2026-01-01T00:00:00Z", data, ...more });
const on = (strategy: object, read?: string) => ({ schedule: { on: strategy, ...(read === undefined ? {} : { read }) } });

test("`on` starts a run for each time that its events are complete", SOON, async (context) => {
  for (const [name, schedule, expected] of [
    ["one", on({ one: { with: { type: "a" } } }), [[1], [2], [4]]],
    ["all", on({ all: [{ with: { type: "b" } }, { with: { type: "a" } }] }), [[1, 3], [4, 5]]],
    ["any", on({ any: [{ with: { type: "b" } }, { with: { type: "a", data: "${ . > 1 }" } }] }), [[2], [3], [4], [5]]],
    ["any until events", on({ any: [], until: { one: { with: { type: "b" } } } }), [[1, 2], [4]]],
    ["any until a condition", on({ any: [{ with: { type: "a" } }], until: "${ . == 4 }" }), [[1, 2]]],
    ["correlation", on({ all: [{ with: { type: "a" }, correlate: { k: { from: "${ .data > 1 }", expect: "${ .want }" } } }, { with: { type: "b" }, correlate: { k: { from: "${ .data > 1 }" } } }] }), [[2, 3], [4, 5]]],
    ["envelope", on({ one: { with: { type: "b" } } }, "envelope"), [[event("b", 3, 3)], [event("b", 5, 5)]]],
  ] as const) {
    await during(await newFile(context), async (store) => {
      // The first events come before the schedule, and one comes twice.
      for (const [type, id] of [["a", 1], ["a", 2], ["a", 1]] as const) store.receive(event(type, id, id));
      const { runs, ended } = follow(store, definition([ASK], schedule), { model: { complete: async (given: Json) => (given as { given: Json }).given } }, { want: true });
      await pause(50);
      for (const [type, id] of [["b", 3], ["a", 4], ["b", 5]] as const) store.receive(event(type, id, id));
      await until(() => runs.length >= expected.length);
      await pause(50);
      const ordered = [...runs].sort(([left], [right]) => left < right ? -1 : 1);
      assert.deepEqual(ordered, expected.map((input, index) => [`s/${index + 1}`, input]), name);
      store.cancelSchedule("s");
      assert.deepEqual(await ended, { status: "cancelled" });
    });
  }
});

test("a schedule remembers over a restart which events it has", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([ASK], on({ all: [{ with: { type: "a" }, correlate: { k: { from: "${ .data }" } } }, { with: { type: "b" }, correlate: { k: { from: "${ .data }" } } }] }));
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    store.receive(event("a", 1, 7));
    follow(store, source, { model }).ended.catch(() => {});
    await pause(100);
  });
  await during(file, async (store) => {
    // Other events are kept as long as the schedule has not looked at them, and the first one is with the schedule.
    store.receive(event("b", 2, 8));
    store.receive(event("b", 3, 7));
    store.forgetEvents(new Date(Date.now() + 1000));
    const { runs } = follow(store, source, { model });
    await until(() => runs.length === 1);
    assert.deepEqual(calls, [{ given: [7, 7] }]);
    await pause(50);
    store.cancelSchedule("s");
  });
  await during(file, (store) => {
    // A schedule that has ended needs no events. Otherwise this would be a known event with other content.
    store.receive(event("b", 4, 1));
    store.forgetEvents(new Date(Date.now() + 1000));
    store.receive(event("b", 4, 2));
  });
  assert.equal(calls.length, 1);
});

test("an expression that fails stops the call, and the schedule stays", SOON, async (context) => {
  await during(await newFile(context), async (store) => {
    const source = definition([ASK], on({ one: { with: { type: "a" }, correlate: { k: { from: "${ .data.x }" } } } }));
    const { ended } = follow(store, source, countingModel());
    store.receive(event("a", 1, "text"));
    const failed = (error: unknown) => error instanceof WorkflowExecutionError && error.code === "expression_error" && error.reference === "/schedule/on";
    await assert.rejects(ended, failed);
    assert.equal(store.schedules().length, 1);
    await assert.rejects(follow(store, source, countingModel()).ended, failed);
    store.cancelSchedule("s");
  });
});

test("whenever the storage stops, each run is started once", { timeout: 60_000 }, async (context) => {
  const move = stopClock(context, "2026-01-01T00:00:00Z");
  const source = definition([{ s: { set: { x: 1 } } }], every(1000));
  let writes = 0;
  for (let stopped = true; stopped; writes++) {
    const file = await newFile(context);
    move("2026-01-01T00:00:00Z");
    await during(file, async (store) => {
      follow(store, source).ended.catch(() => {});
      await until(() => store.schedules().length === 1);
    });
    move("2026-01-01T00:00:03.5Z");
    stopped = await failingAfter(writes, () => during(file, async (store) => {
      const { runs, ended } = follow(store, source);
      let stopped = false;
      ended.catch(() => { stopped = true; });
      await until(() => stopped || runs.length === 3);
      return stopped;
    })).catch((error: unknown) => {
      assert.ok(refused("failed")(error), String(error));
      return true;
    });
    await during(file, async (store) => {
      follow(store, source).ended.catch(() => {});
      await until(() => store["db"].all("SELECT 1 FROM runs WHERE outcome IS NOT NULL").length >= 3);
      await pause(20);
    });
    assert.deepEqual(endings(file).sort(), [["s/1", "output"], ["s/2", "output"], ["s/3", "output"]], `after ${writes} writes`);
  }
  assert.ok(writes > 10);
});
