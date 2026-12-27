import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { nextTime, readCron, zoneClock } from "../src/cron.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";
import { definition } from "./stored-runs.js";

type Case = { cron: string; refused?: true; zone: string; after: string; due: string[] };
const cases = JSON.parse(await readFile(new URL("../../../../tests/fixtures/javascript-cron.json", import.meta.url), "utf8")) as Case[];

const run = (cron: string) => executeLiteralWorkflow(definition([{ s: { set: { x: 1 } } }], { schedule: { cron } }), {});
const refused = (error: unknown) => error instanceof WorkflowExecutionError && error.code === "workflow_semantic_error" && error.reference === "/schedule"
  && error.message === "cron expression or deployment timezone is invalid";

test("cron expressions match the shared fixture", async () => {
  for (const { cron, refused: refusal, zone, after, due } of cases) {
    if (refusal) {
      await assert.rejects(run(cron), refused, cron);
      continue;
    }
    const clock = zoneClock(zone);
    let time = Date.parse(after);
    for (const expected of due) {
      time = nextTime(readCron(cron)!, time, clock)!;
      assert.equal(new Date(time).toISOString(), new Date(expected).toISOString(), `${cron} in ${zone} after ${after}`);
    }
  }
});

test("what core's cron parser reads in a way of its own is refused", async () => {
  for (const cron of ["0 0 L * *", "0 0 * * 5#2", "0 0 1w * *", "R * * * *", "0 0 ? * *", "0 22-4 * * *", "1-1 * * * *", "59/5 * * * *", "0 0 * * sat/2", "٥ * * * *", `${"0,".repeat(130)}0 * * * *`]) {
    await assert.rejects(run(cron), refused, cron);
  }
});

test("a time zone must be known", () => {
  assert.throws(() => zoneClock("Mars/Base"), RangeError);
});
