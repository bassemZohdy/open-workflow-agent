import assert from "node:assert/strict";
import { StatementSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { WorkflowStore } from "../src/run-store.js";
import { readFixture } from "./scripted-host.js";
import { during, execute, failingAfter, newFile, outcome, refused } from "./stored-runs.js";

/** `tests/contract/test_proposed_boundary_tests.py` explains the fields and runs the same cases in Python. */
type Event = Parameters<WorkflowStore["receive"]>[0];
type Case = {
  test: string; id: string; scenario: "stop" | "arrive" | "cancel"; workflow: object; input: unknown; events: [Event, Event]; output: unknown; error?: unknown;
};

/** Runs `work` and calls `act` once, just before the change of the file with this number. Says whether it came to that. */
async function actingAt(number: number, act: () => void, work: () => Promise<void>): Promise<boolean> {
  const { run } = StatementSync.prototype;
  let acted = false;
  StatementSync.prototype.run = function (...values) {
    if (number-- === 0) {
      acted = true;
      // The event comes from outside, so not within the change that is going on.
      queueMicrotask(act);
    }
    return Reflect.apply(run, this, values) as ReturnType<StatementSync["run"]>;
  };
  try {
    await work();
    return acted;
  } finally {
    StatementSync.prototype.run = run;
  }
}

const waiting = async (store: WorkflowStore, ended: () => boolean) => {
  while (store.unfinished().length === 0 && !ended()) await pause(1);
  await pause(20); // The listener has been stored.
};

for (const recorded of await readFixture<Case[]>("proposed-boundary-tests.json")) {
  const { scenario, workflow, input, events: [first, second], output, error } = recorded;
  const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: recorded.id, version: "1.0.0" }, ...workflow });
  const start = (store: WorkflowStore) => outcome(execute(store, source, {}, input));

  async function arrives(context: TestContext, number: number): Promise<boolean> {
    return during(await newFile(context), async (store) => {
      store.receive(first);
      let result: unknown;
      const acted = await actingAt(number, () => { store.receive(second); }, async () => {
        const run = start(store).then((value) => { result = value; });
        await waiting(store, () => result !== undefined);
        if (result === undefined) store.receive(second);
        await run;
      });
      assert.deepEqual(result, { output }, `event at write ${number}`);
      return acted;
    });
  }

  /** Lets every change after the first `number` fail, as a process does that is gone. */
  async function stops(context: TestContext, number: number): Promise<boolean> {
    const file = await newFile(context);
    let cancelled = false;
    const stopped = await during(file, (store) => failingAfter(number, async () => {
      let ended = false;
      let run: Promise<unknown> | undefined;
      try {
        store.receive(first);
        run = start(store).catch((failure: unknown) => failure).finally(() => { ended = true; });
        await waiting(store, () => ended);
        if (scenario === "cancel") cancelled = store.cancel("r");
        store.receive(second);
        store.receive(first);
      } catch (failure) {
        return failure;
      }
      return run;
    }));
    if (stopped instanceof Error) assert.ok(refused("failed")(stopped) || stopped.message === "controlled crash", String(stopped));
    const expected = cancelled ? { error } : { output };
    if (!(stopped instanceof Error)) assert.deepEqual(stopped, expected);
    for (let again = 0; again < 2; again++) {
      await during(file, async (store) => {
        store.receive(first);
        store.receive(second);
        assert.deepEqual(await start(store), expected, `stopped after ${number} writes`);
      });
    }
    return stopped instanceof Error;
  }

  test(`proposed test ${recorded.test}: ${recorded.id}`, { timeout: 120_000 }, async (context) => {
    let number = 0;
    while (await (scenario === "arrive" ? arrives : stops)(context, number)) number++;
    assert.ok(number > 10, `${number} writes`);
  });
}
