import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow } from "../src/workflow-execution.js";
import { readFixture } from "./scripted-host.js";
import { newFile, refused } from "./stored-runs.js";

/** `tests/contract/test_proposed_tenant_tests.py` explains the fields and runs the same cases in Python. */
type Owned<T> = { owner?: string } & T;
type Case = {
  test: string; id: string; workflow: object; runs: Owned<{ input: unknown }>[];
  events: Owned<{ event: { type: string } }>[]; later: Case["events"]; first: unknown[]; last: unknown[];
};

for (const { test: name, id, workflow, runs, events, later, first, last } of await readFixture<Case[]>("proposed-tenant-tests.json")) {
  test(`proposed test ${name}: ${id}`, { timeout: 60_000 }, async (context) => {
    const file = await newFile(context);
    const definition = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: id, version: "1.0.0" }, ...workflow });
    const found: unknown[] = runs.map(() => null);
    for (const [received, expected] of [[events, first], [later, last]] as const) {
      const store = new WorkflowStore(file);
      const left = received === events ? runs.map(({ owner, input }, index) => ({ run: `${index}`, workflow: definition, input, owner })) : store.unfinished();
      const ended = left.map(({ run, workflow, input, owner }) => executeLiteralWorkflow(workflow, input, { owner, storage: { store, run } })
        .then(({ output }) => { found[Number(run)] = output; }, (error: unknown) => { assert.ok(refused("stopped")(error)); }));
      await pause(200);
      for (const { event, owner } of received) store.receive(event, { owner });
      for (let tries = 0; tries < 100 && JSON.stringify(found) !== JSON.stringify(expected); tries++) await pause(20);
      // Whatever an event reached by mistake would have ended by now.
      await pause(200);
      await Promise.all([store.close(), ...ended]);
      assert.deepEqual(found, expected);
    }
  });
}
