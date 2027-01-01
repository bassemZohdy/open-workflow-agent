import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { loadWorkflowDefinition, WorkflowDefinitionError } from "../src/workflow-definition.js";
import { readFixture } from "./scripted-host.js";
import { newFile } from "./stored-runs.js";

/** `tests/contract/test_proposed_schedule_tests.py` explains the fields and runs the same cases in Python. */
type Case = {
  test: string; id: string; workflow: object; input: unknown; timezone?: string; events?: unknown[];
  processes: { from?: number; at?: number; kill?: number | "due" | "created" }[];
  calls: [least: number, most: number, ask: unknown][]; runs: string[]; fields?: Record<string, { at: string; invalid: unknown[] }>;
};
type Line = { ready?: true; begun?: number; stopped?: true; call?: unknown; at?: number; runs?: string[] };
const START = Date.UTC(2026, 2, 28, 12);

function launch(...values: string[]) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./scheduled-runs.js", import.meta.url)), ...values], {
    // The time zone of the machine must not matter.
    stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, TZ: "America/New_York" },
  });
  const lines: Line[] = [];
  let ended = false;
  const reader = createInterface(child.stdout).on("line", (line) => { lines.push(JSON.parse(line)); }).on("close", () => { ended = true; });
  /** The next line that the process writes, or nothing when it is late. */
  const next = async (until: number): Promise<Line | undefined> => {
    while (lines.length === 0) {
      if (Date.now() >= until) return undefined;
      assert.ok(!ended, "the process ended");
      await pause(5);
    }
    return lines.shift();
  };
  return { child, reader, next };
}

for (const recorded of await readFixture<Case[]>("proposed-schedule-tests.json")) {
  test(`proposed test ${recorded.test}: ${recorded.id}`, { timeout: 180_000 }, async (context) => {
    const { id, workflow, input, timezone, events, processes, calls: expected, runs } = recorded;
    const file = await newFile(context);
    const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: id, version: "1.0.0" }, ...workflow });
    const definition = JSON.stringify({ workflow: source, input, timezone, events });
    const calls: [at: number, ask: unknown][] = [];
    let [begun, first] = [0, 0];
    for (const [index, planned] of processes.entries()) {
      let late: number | undefined;
      if (planned.from === undefined) {
        late = begun;
        await pause(Math.max(0, begun + (planned.at! - first) * 1000 - Date.now()));
      } else first = planned.from;
      const { kill } = planned;
      const { child, reader, next } = launch(file, definition, JSON.stringify({ start: START, from: first, late, create: index === 0, kill }));
      context.after(() => child.kill("SIGKILL"));
      const ended = Promise.all([once(child, "exit"), once(reader, "close")]);
      const ready = await next(Date.now() + 60_000);
      assert.ok(ready?.ready);
      begun = ready.begun!;
      const most = typeof kill === "number" ? kill : Math.max(...expected.map(([, latest]) => latest));
      const until = begun + (most - first + (typeof kill === "string" ? 30 : 0)) * 1000;
      while (kill !== undefined || calls.length < expected.length) {
        const line = await next(until);
        assert.ok(line !== undefined || typeof kill !== "string", "it did not stop");
        if (line === undefined || line.stopped) break;
        calls.push([line.at!, line.call]);
      }
      if (kill === undefined) {
        for (let line; (line = await next(Date.now() + 1000)) !== undefined;) calls.push([line.at!, line.call]);
        child.stdin.write("\n");
        assert.deepEqual(await next(Date.now() + 30_000), { runs });
      } else child.kill("SIGKILL");
      await ended;
    }
    const byAsk = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
    calls.sort((left, right) => byAsk(JSON.stringify(left[1]), JSON.stringify(right[1])) || left[0] - right[0]);
    const sorted = [...expected].sort((left, right) => byAsk(JSON.stringify(left[2]), JSON.stringify(right[2])) || left[0] - right[0]);
    assert.deepEqual(calls.map(([, ask]) => ask), sorted.map(([, , ask]) => ask));
    calls.forEach(([at], place) => assert.ok(at >= sorted[place][0] - 0.01 && at <= sorted[place][1], JSON.stringify([calls, sorted])));
  });
}

for (const { id, workflow, fields = {} } of await readFixture<Case[]>("proposed-schedule-tests.json")) {
  for (const [name, { at, invalid }] of Object.entries(fields)) {
    test(`proposed test ${name}: ${at}`, async () => {
      const definition = { document: { dsl: "1.0.3", namespace: "tests", name: id, version: "1.0.0" }, ...workflow };
      assert.deepEqual(await loadWorkflowDefinition(JSON.stringify(definition)), definition);
      for (const value of invalid) {
        const changed = structuredClone(definition) as Record<string, unknown>;
        const path = at.split("/").slice(1);
        const last = path.pop()!;
        path.reduce((node, part) => node[part] as Record<string, unknown>, changed)[last] = value;
        await assert.rejects(loadWorkflowDefinition(JSON.stringify(changed)), WorkflowDefinitionError, JSON.stringify(value));
      }
    });
  }
}
