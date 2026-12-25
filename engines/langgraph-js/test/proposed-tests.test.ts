import assert from "node:assert/strict";
import test from "node:test";

import type { Observation } from "../src/native-streams.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";
import { type ModelScript, readFixture, scriptedModel } from "./scripted-host.js";

/** `tests/contract/test_proposed_tests.py` explains the fields and runs the same cases in Python. */
type Case = {
  test: string; id: string; workflow?: object; tasks: unknown[]; input: unknown; model?: ModelScript; prompts?: number;
  history: string[]; completes?: string[]; waits?: [least: number, most: number][]; output?: unknown; error?: unknown;
};

const MARKS = { started: "+", completed: "-", faulted: "!", interrupted: "?" } as const;
/** Milliseconds that a busy machine may add to a wait. */
const LATE = 3_000;

function source({ id, tasks, workflow }: Case, observed: boolean): string {
  const nativeExtensions = ["langgraph.streams", "langgraph.streams.tasks"].map((name) => ({ name, version: "1.0.0", required: true }));
  const document = { dsl: "1.0.3", namespace: "tests", name: id, version: "1.0.0", ...(observed ? { metadata: { owa: { nativeExtensions } } } : {}) };
  return JSON.stringify({ document, do: tasks, ...workflow });
}

/** The events of each fork branch, whose order is fixed, by the branch. */
function byBranch(history: string[]): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const event of history) (groups[/^.(.*\/fork\/branches\/\d+)?/.exec(event)![1] ?? ""] ??= []).push(event);
  return groups;
}

function checkWaits(waits: [number, number][], events: { time: number; event: string }[]): void {
  const failed = events.filter(({ event }) => event.startsWith("!"));
  const retried = events.filter(({ event }) => event.startsWith("+")).slice(1);
  assert.equal(retried.length, waits.length);
  for (const [index, [least, most]] of waits.entries()) {
    const wait = retried[index].time - failed[index].time;
    assert.ok(wait >= least * 1000 - 1 && wait <= most * 1000 + LATE, `waited ${wait} ms`);
  }
}

for (const run of await readFixture<Case[]>("proposed-tests.json")) {
  test(`proposed test ${run.test}: ${run.id}`, { timeout: 30_000 }, async () => {
    const outcome = async (observed: boolean) => {
      const prompts: unknown[] = [];
      const events: { time: number; event: string }[] = [];
      const onObservation = (event: Observation) => {
        if (event.mode === "tasks") events.push({ time: performance.now(), event: `${MARKS[event.data.status]}${event.task_reference}` });
      };
      const options = { model: scriptedModel(run.model ?? {}, prompts), ...(observed ? { onObservation } : {}) };
      const result = await executeLiteralWorkflow(source(run, observed), run.input as never, options).then(({ output }) => ({ output }), (error: unknown) => {
        assert.ok(error instanceof WorkflowExecutionError, String(error));
        return { error: error.asDict() };
      });
      assert.deepEqual(result, run.error === undefined ? { output: run.output } : { error: run.error });
      assert.equal(prompts.length, run.prompts ?? 0);
      return events;
    };

    const events = await outcome(true);
    const history = events.map(({ event }) => event);
    assert.deepEqual(byBranch(history), byBranch(run.history));
    if (run.completes !== undefined) {
      const order = run.completes.map((reference) => `-${reference}`);
      assert.deepEqual(history.filter((event) => order.includes(event)), order);
      const joined = order[0].slice(0, order[0].lastIndexOf("/fork/"));
      assert.ok(history.indexOf(order.at(-1)!) < history.indexOf(joined));
    }
    if (run.waits !== undefined) checkWaits(run.waits, events.filter(({ event }) => event.endsWith("/try/0/call")));
    // Reading the history needs a declaration that ADK does not accept. Without it the outcome is the same.
    if (run.waits === undefined) await outcome(false);
  });
}
