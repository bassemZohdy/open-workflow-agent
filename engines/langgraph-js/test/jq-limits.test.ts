import assert from "node:assert/strict";
import test from "node:test";

import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

function run(tasks: unknown[], input: unknown) {
  const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "limits", version: "1.0.0" }, do: tasks });
  return executeLiteralWorkflow(source, input);
}

const set = (value: unknown) => [{ t: { set: value } }];
// Doubling a text 30 times needs more memory than jq has.
const EXHAUSTING = '${ reduce range(30) as $i ("x"; . + .) | length }';

// This test comes first because jq is compiled only once per process.
test("a failure to load jq does not affect later runs", async (context) => {
  context.mock.method(WebAssembly, "compile", () => Promise.reject(new Error("controlled load failure")), { times: 1 });
  await assert.rejects(run(set({ n: 1 }), {}), /controlled load failure/);
  assert.deepEqual((await run(set({ n: "${ 1 + 1 }" }), {})).output, { n: 2 });
});

test("a variable may be as large as a value may be", async () => {
  // As program text, a value of this size overflowed jq's stack: it crashed or never returned.
  for (const length of [1_033_500, 1_040_000, 1_048_500]) {
    const { output } = await run(set({ sizes: "${ [$input.d, $context.d, .d] | map(length) }" }), { d: "x".repeat(length) });
    assert.deepEqual(output, { sizes: [length, length, length] });
  }
  const numbers = Array.from({ length: 200_000 }, (_, index) => index % 10);
  assert.deepEqual((await run(set({ sum: "${ $input | add }" }), numbers)).output, { sum: 900_000 });
});

test("an expression that exhausts jq fails only its own run and is not caught", async () => {
  const guarded = [{ g: { try: set({ n: EXHAUSTING }), catch: { do: [{ h: { set: { caught: true } } }] } } }];
  const add = (n: number) => run(set({ n: "${ .n + 1 }" }), { n });
  const failed = assert.rejects(run(guarded, {}), (error: unknown) => {
    assert.ok(error instanceof WorkflowExecutionError);
    assert.deepEqual(error.asDict(), {
      code: "expression_error", message: "jq ran out of resources while evaluating an expression",
      details: { reason: "evaluator_crashed", instance: "/do/0/g/try/0/t" },
    });
    return true;
  });
  const others = await Promise.all([1, 2, 3, 4, 5].map(add));
  assert.deepEqual(others.map(({ output }) => output), [2, 3, 4, 5, 6].map((n) => ({ n })));
  await failed;
  assert.deepEqual((await add(6)).output, { n: 7 });
});

test("an expression too long for jq's stack is rejected before execution", async () => {
  const quoted = (length: number) => `\${"${"x".repeat(length - 2)}"}`;
  assert.deepEqual((await run(set({ v: quoted(524_288) }), {})).output, { v: "x".repeat(524_286) });
  await assert.rejects(run(set({ v: quoted(524_289) }), {}), (error: unknown) => {
    assert.ok(error instanceof WorkflowExecutionError);
    assert.deepEqual(error.asDict(), {
      code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile",
      details: { reference: "/do/0/t/set" },
    });
    return true;
  });
});
