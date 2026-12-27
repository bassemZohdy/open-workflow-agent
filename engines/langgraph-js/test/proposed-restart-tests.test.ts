import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { readFixture } from "./scripted-host.js";
import { newFile } from "./stored-runs.js";

/** `tests/contract/test_proposed_restart_tests.py` explains the fields and runs the same cases in Python. */
type Case = {
  test: string; id: string; workflow: object; input: unknown; restart: number; ends: [least: number, most: number];
  calls: string[]; kill?: "decision"; cancel?: true; late?: object[]; workflows?: object[]; child?: unknown; output?: unknown; error?: unknown;
};
type Line = { call?: string; decided?: true; output?: unknown; error?: unknown };

function start(file: string, ...definition: string[]) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./restarted-run.js", import.meta.url)), file, ...definition], { stdio: ["ignore", "pipe", "inherit"] });
  const lines: Line[] = [];
  const reader = createInterface(child.stdout).on("line", (line) => { lines.push(JSON.parse(line)); });
  return { child, lines, reader, ended: Promise.all([once(child, "exit"), once(reader, "close")]) };
}

for (const recorded of await readFixture<Case[]>("proposed-restart-tests.json")) {
  test(`proposed test ${recorded.test}: ${recorded.id}`, { timeout: 120_000 }, async (context) => {
    const { id, workflow, input, restart, ends: [least, most], calls, kill, cancel, late, workflows, child, output, error } = recorded;
    const file = await newFile(context);
    const document = { dsl: "1.0.3", namespace: "tests", name: id, version: "1.0.0" };
    const definition = [JSON.stringify({ document, ...workflow }), JSON.stringify(input)];
    const expected = error === undefined ? { output } : { error };
    const processes: ReturnType<typeof start>[] = [];
    context.after(() => { for (const { child } of processes) child.kill("SIGKILL"); });
    const next = (...values: string[]) => {
      processes.push(start(file, ...values));
      return processes.at(-1)!;
    };

    const started = Date.now();
    const first = next(...definition, ...(cancel ? [JSON.stringify(late)] : workflows ? ["", JSON.stringify(workflows)] : kill === undefined ? [] : [kill]));
    await once(first.reader, "line");
    if (cancel) await first.ended;
    else if (kill === undefined) await pause(1_000); // The answer is stored and the wait has begun.
    else while (!first.lines.some(({ decided }) => decided)) await once(first.reader, "line");
    first.child.kill("SIGKILL");
    await first.ended;
    // The workflow itself has ended without its child.
    if (child !== undefined) assert.deepEqual(first.lines.splice(first.lines.findIndex((line) => "output" in line), 1), [expected]);
    await pause(started + restart * 1000 - Date.now());

    const second = next();
    await second.ended;
    const took = Date.now() - started;
    assert.ok(took >= least * 1000 && took <= most * 1000, `ended after ${took} ms`);
    // It ends once, and its outcome is all that it says besides its calls. A cancelled run has already ended.
    assert.deepEqual((cancel ? first : second).lines.pop(), child === undefined ? expected : { output: child });
    assert.deepEqual([...first.lines, ...second.lines].filter(({ decided }) => !decided), calls.map((call) => ({ call })));

    // The workflow has ended for good: nothing is left to continue, and its outcome stays.
    const third = next();
    await third.ended;
    assert.deepEqual(third.lines, []);
    const again = next(...definition);
    await again.ended;
    assert.deepEqual(again.lines, [expected]);
  });
}
