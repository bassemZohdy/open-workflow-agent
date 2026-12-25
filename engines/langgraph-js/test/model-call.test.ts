import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { ModelCallError, type WorkflowModel } from "../src/model-call.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

type Fixture = {
  id: string; instruction?: string; workflow?: object; tasks?: unknown[]; input: unknown; prompts: unknown[]; output?: unknown; error?: unknown;
  model: { responses?: unknown[]; failures?: number; unresolved?: string; bounded?: boolean };
};
const fixtures = JSON.parse(await readFile(new URL("../../../../tests/fixtures/javascript-model-call.json", import.meta.url), "utf8")) as Fixture[];
const LLM = "llm:1.0.0@default";
const AGENT = "agent:1.0.0@default";

function workflow(tasks: unknown[], fields: object = {}): string {
  return JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "llm-call", version: "1.0.0" }, do: tasks, ...fields });
}

function scripted(script: Fixture["model"], prompts: unknown[]): WorkflowModel {
  const responses = [...(script.responses ?? [])];
  let failures = script.failures ?? 0;
  return {
    async complete(prompt) {
      prompts.push(prompt);
      if (script.unresolved === "timeout") return new Promise(() => undefined);
      if (script.unresolved === "transport_failure") throw new Error("private provider detail");
      if (script.unresolved === "invalid_response") return Number.NaN;
      if (failures-- > 0) throw new ModelCallError("controlled fake model failure");
      assert.ok(responses.length > 0, "unexpected model call");
      return responses.shift();
    },
  };
}

async function fault(run: Promise<unknown>): Promise<WorkflowExecutionError> {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof WorkflowExecutionError, String(error));
    return error;
  }
  return assert.fail("workflow did not fail");
}

for (const fixture of fixtures) {
  test(`model call matches shared fixture: ${fixture.id}`, async () => {
    const prompts: unknown[] = [];
    const source = fixture.tasks === undefined ? undefined : workflow(fixture.tasks, fixture.workflow);
    const run = executeLiteralWorkflow(source, fixture.input, {
      ...(fixture.instruction === undefined ? {} : { agentInstruction: fixture.instruction }),
      model: scripted(fixture.model, prompts), ...(fixture.model.unresolved === "timeout" ? { modelTimeoutMs: 50 } : {}),
    });
    if (fixture.error === undefined) assert.deepEqual((await run).output, fixture.output);
    else assert.deepEqual((await fault(run)).asDict(), fixture.error);
    assert.deepEqual(prompts, fixture.prompts);
  });
}

test("calls outside the profile are rejected before the model is reached", async () => {
  const prompts: unknown[] = [];
  const model = scripted({ responses: ["unused"] }, prompts);
  const first = { a: { call: LLM } };
  for (const task of [
    { call: "llm" }, { call: "llm:2.0.0@default" }, { call: "llm:1.0.0@other" }, { call: "agent" }, { call: "agent:2.0.0@default" },
    { call: "custom" }, { call: "http", with: { method: "get", endpoint: "https://example.test" } },
  ]) {
    const error = await fault(executeLiteralWorkflow(workflow([first, { t: task }]), {}, { model }));
    assert.equal(error.code, "unsupported_workflow_feature");
    assert.equal(error.reference, "/do/1/t");
  }
  const expression = await fault(executeLiteralWorkflow(workflow([first, { t: { call: LLM, with: { p: "${ $nope }" } } }]), {}, { model }));
  assert.equal(expression.code, "expression_error");
  assert.equal(expression.reference, "/do/1/t/with");
  assert.deepEqual(prompts, []);
});

test("a model call without a host model is rejected at admission", async () => {
  const error = await fault(executeLiteralWorkflow(workflow([{ s: { set: { n: 1 } } }, { t: { call: LLM } }]), {}));
  assert.equal(error.code, "unsupported_workflow_feature");
  assert.equal(error.reference, "/do/1/t");
  // The generated default workflow calls the agent.
  assert.equal((await fault(executeLiteralWorkflow(undefined, {}))).reference, "/do/0/respond");
});

test("a direct model call returns a tool request as data and an agent call never runs one", async () => {
  const request = { tool_call: { name: "shell", arguments: { command: "id" } } };
  const direct = await executeLiteralWorkflow(workflow([{ t: { call: LLM } }]), {}, { model: scripted({ responses: [request] }, []) });
  assert.deepEqual(direct.output, request);
  const prompts: unknown[] = [];
  const error = await fault(executeLiteralWorkflow(workflow([{ t: { call: AGENT } }]), {}, { model: scripted({ responses: [request, "unused"] }, prompts) }));
  assert.equal(error.code, "tool_error");
  assert.equal(prompts.length, 1);
});

test("the agent instruction is bounded", async () => {
  for (const agentInstruction of ["x".repeat(65_537), 1 as unknown as string]) {
    await assert.rejects(executeLiteralWorkflow(workflow([{ t: { set: { n: 1 } } }]), {}, { agentInstruction }), RangeError);
  }
});

test("a response that is not bounded JSON is an unresolved outcome", async () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const response of [
    undefined, Number.NaN, 1n, () => 1, new Date(0), new Map(), cyclic, [undefined], "x".repeat(1_048_577), "\ud800", { "\ud800": 1 },
    { get secret() { throw new Error("getter-secret"); } },
  ]) {
    const error = await fault(executeLiteralWorkflow(workflow([{ t: { call: LLM } }]), {}, { model: { complete: async () => response } }));
    assert.deepEqual(error.asDict(), {
      code: "workflow_execution_error", message: "model returned an unusable outcome", details: { reason: "invalid_response", instance: "/do/0/t" },
    });
  }
});

test("the time limit aborts the model and keeps the timeout reason", async () => {
  let aborted = false;
  const model: WorkflowModel = {
    complete: (_, { signal }) => new Promise((_resolve, fail) => signal.addEventListener("abort", () => {
      aborted = true;
      fail(new ModelCallError("late failure"));
    })),
  };
  const error = await fault(executeLiteralWorkflow(workflow([{ t: { call: LLM } }]), {}, { model, modelTimeoutMs: 20 }));
  assert.equal(aborted, true);
  assert.deepEqual(error.asDict().details, { reason: "timeout", instance: "/do/0/t" });
  for (const modelTimeoutMs of [0, -1, 1.5, Number.NaN, 120_001]) {
    await assert.rejects(executeLiteralWorkflow(workflow([{ t: { set: { n: 1 } } }]), {}, { modelTimeoutMs }), RangeError);
  }
});

test("a model cannot change workflow state through its prompt or a retained response", async () => {
  const retained = { list: [1] };
  const model: WorkflowModel = {
    async complete(prompt) {
      (prompt as Record<string, unknown>).q = "changed";
      setImmediate(() => retained.list.push(2));
      return retained;
    },
  };
  const tasks = [{ t: { call: LLM, output: { as: "${ {answer: ., asked: $input.q} }" } } }, { u: { set: { v: "${ . }" } } }];
  const result = await executeLiteralWorkflow(workflow(tasks), { q: "original" }, { model });
  assert.deepEqual(result.output, { v: { answer: { list: [1] }, asked: "original" } });
});

test("an unexpected model error is reported without its message", async () => {
  const model: WorkflowModel = { complete() { throw new Error("private provider detail"); } };
  const error = await fault(executeLiteralWorkflow(workflow([{ t: { call: LLM } }]), {}, { model }));
  assert.ok(!JSON.stringify(error.asDict()).includes("private"));
  assert.deepEqual(error.asDict().details, { reason: "transport_failure", instance: "/do/0/t" });
});
