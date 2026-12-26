import { writeSync } from "node:fs";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";

import { WorkflowStore } from "../src/run-store.js";
import { runSchedule } from "../src/workflow-execution.js";

/** One process of a schedule in `proposed-schedule-tests.test.ts`. It writes a line of JSON for each model call. */
type Options = { start: number; from: number; late?: number; create: boolean; kill?: number | "due" | "created" };
const [, , file, recorded, given] = process.argv;
if (file !== undefined) {
  const { workflow, input, timezone, events = [] } = JSON.parse(recorded) as { workflow: string; input: unknown; timezone?: string; events?: [number, string, number][] };
  const { start, from, late, create, kill } = JSON.parse(given) as Options;
  const say = (line: object) => writeSync(1, `${JSON.stringify(line)}\n`);
  const machine = Date.now;
  // The clock stands still until the schedule is there.
  let clock = () => start;
  Date.now = () => clock();
  const model = { complete: async (prompt: unknown) => {
    const { ask } = prompt as { ask: string };
    say({ call: ask, at: (Date.now() - start) / 1000 });
    return { answer: ask };
  } };
  const stop = (): never => {
    say({ stopped: true });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    throw new Error("unreachable");
  };
  const { openSchedule } = WorkflowStore.prototype;
  WorkflowStore.prototype.openSchedule = function (name, definition, identity) {
    const stored = openSchedule.call(this, name, definition, kill === "due" ? stop : identity);
    return kill !== "created" ? stored : { ...stored, begin: (...values) => {
      stored.begin(...values);
      stop();
    } };
  };

  if (create) {
    const store = new WorkflowStore(file);
    const created = runSchedule(workflow, input, { model, storage: { store, schedule: "s" }, timezone });
    while (store.schedules().length === 0) await pause(1);
    await Promise.allSettled([store.close(), created]);
  }
  const begun = late ?? machine();
  clock = () => start + from * 1000 + machine() - begun;
  const store = new WorkflowStore(file);
  const schedules = store.schedules();
  const ended = schedules.map(({ schedule, ...one }) => runSchedule(one.workflow, one.input, { model, storage: { store, schedule }, timezone: one.timezone }));
  say({ ready: true, begun });
  const publish = async () => {
    for (const [at, type, number] of events) {
      if (at < from || at > from + 50) continue;
      await pause(Math.max(0, start + at * 1000 - Date.now()));
      store.receive({ specversion: "1.0", source: "urn:tests", type, id: `${number}`, time: "2026-01-01T00:00:00Z", data: { n: number } });
    }
  };
  await Promise.all([publish(), once(process.stdin, "data")]);
  for (const { schedule } of schedules) store.cancelSchedule(schedule);
  await Promise.all(ended);
  await store.close();
  const database = new DatabaseSync(file);
  say({ runs: database.prepare("SELECT outcome FROM runs ORDER BY rowid").all().map(({ outcome }) => {
    const { error } = JSON.parse(outcome as string) as { error?: { code: string } };
    return error === undefined ? "completed" : error.code === "invocation_cancelled" ? "cancelled" : "faulted";
  }) });
  database.close();
  process.exit();
}
