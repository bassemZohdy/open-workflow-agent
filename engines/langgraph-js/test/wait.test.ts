import assert from "node:assert/strict";
import test from "node:test";

import type { Json } from "../src/expressions.js";
import { waitSeconds } from "../src/retry.js";
import { WorkflowDefinitionError } from "../src/workflow-definition.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError } from "../src/workflow-execution.js";
import { readFixture } from "./scripted-host.js";

type Fixture = { id: string; tasks: unknown[]; workflow?: object; input: Json; output?: Json; error?: Json; at_least?: number };

const definition = (tasks: unknown[], name = "wait", fields: object = {}) =>
  JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name, version: "1.0.0" }, do: tasks, ...fields });

async function failure(work: Promise<unknown>) {
  const error = await work.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict();
}

for (const fixture of await readFixture<Fixture[]>("javascript-wait.json")) {
  test(`wait matches shared fixture: ${fixture.id}`, { timeout: 10_000 }, async () => {
    const started = performance.now();
    const run = executeLiteralWorkflow(definition(fixture.tasks, fixture.id, fixture.workflow), fixture.input);
    if (Object.hasOwn(fixture, "output")) assert.deepEqual((await run).output, fixture.output);
    else if (fixture.error !== undefined) assert.deepEqual(await failure(run), fixture.error);
    else await assert.rejects(run, WorkflowDefinitionError);
    assert.ok(performance.now() - started >= (fixture.at_least ?? 0) * 1000);
  });
}

test("a wait has the length that core computes", () => {
  // The values are those of core's `_duration_seconds`.
  for (const [value, expected] of [
    [{ days: 1, hours: 2, minutes: 3, seconds: 4, milliseconds: 5 }, 93_784.005], ["P1DT2H3M4.5S", 93_784.5], ["p2d", 172_800],
    [90, 90], ["90", 90], ["2m", 120], ["1.5 H", 5400], ["250MS", 0.25], [null, 0], [true, 1], [false, 0], [-3, -3],
    [{ after: "PT1M" }, 60], [{ after: null, seconds: 5 }, 0], [{ seconds: "2", minutes: true, x: "y" }, 62], [{ seconds: "\u20031e2\u0085\n" }, 100], [{ seconds: "\u001c1" }, undefined], [{ seconds: "1\ufeff" }, undefined], ["\u001c1\u001cs", 1],
    [{ seconds: null }, undefined], [{ seconds: 1, minutes: "1m" }, undefined], [{ hours: {} }, undefined], [{ hours: "" }, undefined],
  ] satisfies [Json, number | undefined][]) assert.equal(waitSeconds(value), expected, JSON.stringify(value));
  for (const value of ["", " ", "x", "1 day", "-1", "1.", ".5", "1e3", "P1W", "PT1\u017f", "\u0661s", "1\ufeff"]) {
    assert.throws(() => waitSeconds(value), { message: `invalid duration: ${value}` });
  }
  assert.throws(() => waitSeconds([{ a: "b" }]), { message: 'invalid duration: [{"a":"b"}]' });
});

test("the end of a wait must be a time that core could store", async () => {
  const at = (wait: Json) => failure(executeLiteralWorkflow(definition([{ w: { wait } }]), {}));
  assert.deepEqual(await at({ days: Number.MAX_SAFE_INTEGER }), {
    code: "expression_error", message: "expression data must be finite JSON with safe integers and bounded nesting",
    details: { reason: "invalid_json", instance: "/do/0/w" },
  });
  assert.equal((await at("${ {seconds: \"1e999\"} }")).message, "timer arming request is invalid");
});

test("a wait sees the variables that core gives it, and no others", async () => {
  const at = (wait: string) => executeLiteralWorkflow(definition([{ w: { wait } }]), 0);
  await at("${ $input + ($context | length) + ($task.definition | length) - 1 }");
  assert.deepEqual((await failure(at("${ $output }"))).details, { reference: "/do/0/w/wait" });
  assert.equal((await failure(at("${ $resume_input }"))).code, "unsupported_workflow_feature");
});

test("a long wait does not end early or delay what stops it", { timeout: 10_000 }, async () => {
  // A single timer of Node cannot last this long and would fire at once.
  const waiting = { w: { wait: { days: 60 } } };
  const started = performance.now();
  const { output } = await executeLiteralWorkflow(definition([{ f: { fork: { compete: true, branches: [waiting, { b: { wait: { milliseconds: 200 }, output: { as: "won" } } }] } } }]), {});
  assert.equal(output, "won");
  assert.ok(performance.now() - started >= 200);
});

test("the capabilities say that a waiting run needs its process, and that the host can store runs", () => {
  const { tasks, waits, persistence, recovery } = literalExecutionCapabilities();
  assert.ok(tasks.includes("wait"));
  assert.deepEqual([waits, persistence, recovery], ["in_process", "host_store", "same_call"]);
});
