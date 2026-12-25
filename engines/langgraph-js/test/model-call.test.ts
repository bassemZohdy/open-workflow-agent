import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { type AgentTool, ModelCallError, ToolCallError, type WorkflowModel } from "../src/model-call.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError } from "../src/workflow-execution.js";

type Fixture = {
  id: string; instruction?: string; workflow?: object; tasks?: unknown[]; input: unknown; prompts: unknown[]; output?: unknown; error?: unknown;
  model: { responses?: unknown[]; failures?: number; unresolved?: string };
  tools?: Record<string, { results: unknown[]; failures?: number }>; toolCalls?: unknown[];
};
/** The fixture file writes long repeated text as `{"$repeat": "y", "$times": 65528}`. */
function expand(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expand);
  if (typeof value !== "object" || value === null) return value;
  const { $repeat, $times } = value as { $repeat?: string; $times?: number };
  if ($repeat !== undefined && $times !== undefined) return $repeat.repeat($times);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)]));
}

const fixtures = expand(JSON.parse(await readFile(new URL("../../../../tests/fixtures/javascript-model-call.json", import.meta.url), "utf8"))) as Fixture[];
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

function scriptedTools(script: Fixture["tools"], calls: unknown[]): AgentTool[] {
  return Object.entries(structuredClone(script ?? {})).map(([name, tool]) => ({
    name,
    async invoke(request) {
      calls.push({ name, arguments: request });
      if ((tool.failures ?? 0) > 0) {
        tool.failures!--;
        throw new ToolCallError("controlled fake tool failure");
      }
      assert.ok(tool.results.length > 0, "unexpected tool call");
      return tool.results.shift();
    },
  }));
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
    const toolCalls: unknown[] = [];
    const source = fixture.tasks === undefined ? undefined : workflow(fixture.tasks, fixture.workflow);
    const run = executeLiteralWorkflow(source, fixture.input, {
      ...(fixture.instruction === undefined ? {} : { agentInstruction: fixture.instruction }),
      agentTools: scriptedTools(fixture.tools, toolCalls),
      model: scripted(fixture.model, prompts), ...(fixture.model.unresolved === "timeout" ? { modelTimeoutMs: 50 } : {}),
    });
    if (fixture.error === undefined) assert.deepEqual((await run).output, fixture.output);
    else assert.deepEqual((await fault(run)).asDict(), fixture.error);
    assert.deepEqual(prompts, fixture.prompts);
    assert.deepEqual(toolCalls, fixture.toolCalls ?? []);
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

const ASK = { tool_call: { name: "act", arguments: { a: { b: 1 } } } };
/** Runs one agent whose model asks for the tool `act`, inside a `try` that would catch any catchable error. */
function askOnce(invoke: AgentTool["invoke"], options: object = {}, prompts: unknown[] = []) {
  const guarded = { g: { try: [{ t: { call: AGENT } }], catch: { do: [{ h: { set: { caught: true } } }] } } };
  return executeLiteralWorkflow(workflow([guarded]), {}, {
    model: scripted({ responses: [ASK, "done"] }, prompts), agentTools: [{ name: "act", invoke }], ...options,
  });
}

test("host options are checked before a workflow starts", async () => {
  const invoke = async () => null;
  const invalid: object[] = [
    { agentInstruction: "x".repeat(65_537) }, { agentInstruction: 1 },
    { agentTools: {} }, { agentTools: [null] }, { agentTools: [{ name: "a" }] }, { agentTools: [{ invoke }] },
    { agentTools: [{ name: "a", invoke }, { name: "a", invoke }] },
    { agentTools: Array.from({ length: 65 }, (_, index) => ({ name: `t${index}`, invoke })) },
    ...["", "1a", "_a", "a b", "a\n", "é", "a".repeat(129)].map((name) => ({ agentTools: [{ name, invoke }] })),
    ...[0, -1, 1.5, Number.NaN, 120_001].flatMap((limit) => [{ modelTimeoutMs: limit }, { toolTimeoutMs: limit }]),
  ];
  for (const options of invalid) {
    await assert.rejects(executeLiteralWorkflow(workflow([{ t: { set: { n: 1 } } }]), {}, options), RangeError, JSON.stringify(options).slice(0, 80));
  }
});

test("a tool that times out or throws unexpectedly has an unknown outcome that catch does not handle", async () => {
  let aborted = false;
  const prompts: unknown[] = [];
  const late: AgentTool["invoke"] = (_, { signal }) => new Promise((_resolve, fail) => signal.addEventListener("abort", () => {
    aborted = true;
    fail(new ToolCallError("late failure"));
  }));
  const unresolved = (reason: string) => ({
    code: "workflow_execution_error", message: "agent tool outcome remains unresolved", details: { reason, instance: "/do/0/g/try/0/t" },
  });
  assert.deepEqual((await fault(askOnce(late, { toolTimeoutMs: 20 }, prompts))).asDict(), unresolved("timeout"));
  assert.equal(aborted, true);
  assert.equal(prompts.length, 1);
  // Only ToolCallError states a known tool failure, so a model error from inside a tool does not count.
  for (const failure of [new Error("private tool detail"), new ModelCallError("private tool detail"), "private tool detail"]) {
    const error = await fault(askOnce(() => { throw failure; }));
    assert.deepEqual(error.asDict(), unresolved("transport_failure"));
  }
});

test("a tool result that is not JSON is refused before the model sees it", async () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const result of [Number.NaN, 1n, () => 1, new Date(0), new Map(), cyclic, [undefined], "\ud800", { get secret() { throw new Error("getter-secret"); } }]) {
    const prompts: unknown[] = [];
    assert.deepEqual((await askOnce(async () => result, {}, prompts)).output, { caught: true });
    assert.equal(prompts.length, 1);
  }
  const prompts: { tool_results?: unknown }[] = [];
  assert.equal((await askOnce(async () => undefined, {}, prompts)).output, "done");
  assert.deepEqual(prompts[1].tool_results, [{ name: "act", result: null }]);
});

test("a tool cannot change the conversation through its request or a retained result", async () => {
  const retained = { list: [1] };
  const prompts: { messages?: unknown }[] = [];
  const responses = [ASK, ASK, "done"];
  const model: WorkflowModel = {
    async complete(prompt) {
      prompts.push(prompt as object);
      retained.list.push(2);
      return responses.shift();
    },
  };
  const invoke: AgentTool["invoke"] = async (request) => {
    (request as { a: { b: number } }).a.b = 99;
    return retained;
  };
  await askOnce(invoke, { model });
  const asked = { role: "assistant", tool_calls: [ASK.tool_call] };
  assert.deepEqual(prompts[2].messages, [
    { role: "user", content: { instruction: "You are a helpful assistant.", tools: ["act"] } },
    asked, { role: "tool", name: "act", content: { list: [1, 2] } }, asked, { role: "tool", name: "act", content: { list: [1, 2, 2] } },
  ]);
});

test("a tool keeps its own state and the host's tool list is fixed when the run starts", async () => {
  class Counter implements AgentTool {
    readonly name = "count";
    private total = 0;
    async invoke() { return ++this.total; }
  }
  const agentTools: AgentTool[] = [new Counter()];
  const request = (name: string) => ({ tool_call: { name, arguments: {} } });
  const responses = [request("count"), request("count"), request("late")];
  const model: WorkflowModel = {
    async complete() {
      if (agentTools.length === 1) agentTools.push({ name: "late", invoke: async () => assert.fail("a late tool ran") });
      return responses.shift();
    },
  };
  const error = await fault(executeLiteralWorkflow(workflow([{ t: { call: AGENT } }]), {}, { model, agentTools }));
  assert.equal(error.code, "tool_error");
  assert.equal(error.message, "agent tool is not approved for managed function context: late");
});

test("capabilities state that only the host supplies agent tools", () => {
  const { agentTools, maxAgentRounds, calls } = literalExecutionCapabilities();
  assert.deepEqual({ agentTools, maxAgentRounds, calls }, { agentTools: "host_supplied", maxAgentRounds: 8, calls: [LLM, AGENT] });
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
