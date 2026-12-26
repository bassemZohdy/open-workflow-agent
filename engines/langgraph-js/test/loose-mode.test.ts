import assert from "node:assert/strict";
import test from "node:test";

import { WorkflowDefinitionError } from "../src/workflow-definition.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";
import { masked, recordingEvents } from "./event-host.js";
import { readFixture, scriptedModel } from "./scripted-host.js";

type Fixture = {
  id: string; tasks: unknown[]; workflow?: object; workflows?: object[]; input: unknown;
  output?: unknown; error?: unknown; events?: unknown[];
};

const LOOSE = { evaluate: { mode: "loose" } };

function definition(tasks: unknown[], fields: object = LOOSE, name = "loose"): string {
  return JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name, version: "1.0.0" }, do: tasks, ...fields });
}

const execute = (tasks: unknown[], input: unknown = {}, options: WorkflowOptions = {}) => executeLiteralWorkflow(definition(tasks), input, options);

async function failure(work: Promise<unknown>) {
  const error = await work.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict();
}

for (const fixture of await readFixture<Fixture[]>("javascript-loose-mode.json")) {
  test(`evaluation mode matches shared fixture: ${fixture.id}`, { timeout: 15_000 }, async () => {
    const { published, events } = recordingEvents();
    const run = executeLiteralWorkflow(definition(fixture.tasks, fixture.workflow ?? {}, fixture.id), fixture.input, {
      events, workflows: (fixture.workflows ?? []).map((workflow) => JSON.stringify(workflow)),
    });
    if (Object.hasOwn(fixture, "output")) assert.deepEqual((await run).output, fixture.output);
    else if (fixture.error !== undefined) assert.deepEqual(await failure(run), fixture.error);
    else await assert.rejects(run, WorkflowDefinitionError);
    assert.deepEqual(masked(published), fixture.events ?? []);
  });
}

test("a language other than jq is rejected before the run", async () => {
  const error = await failure(executeLiteralWorkflow(definition([{ a: { set: { v: 1 } } }], { evaluate: { language: "js" } }), {}));
  assert.deepEqual([error.code, error.details], ["unsupported_workflow_feature", { reference: "/evaluate/language" }]);
  assert.deepEqual(literalExecutionCapabilities().evaluationModes, ["strict", "loose"]);
});

test("loose mode rejects raise, whose errors are literal here", async () => {
  const error = await failure(execute([{ r: { raise: { error: { type: "https://errors.test/x", status: 400 } } } }]));
  assert.deepEqual([error.code, error.details], ["unsupported_workflow_feature", { reference: "/do/0/r" }]);
});

test("loose mode refuses a text that is too long for jq before the run", async () => {
  const error = await failure(execute([{ a: { set: { v: "a".repeat(524_289) } } }]));
  assert.deepEqual([error.code, error.details], ["unsupported_workflow_feature", { reference: "/do/0/a/set" }]);
});

test("an expression that breaks jq ends the run in loose mode too", { timeout: 60_000 }, async () => {
  const error = await failure(execute([{ a: { set: { v: "[range(1e9)] | length" } } }]));
  assert.deepEqual(error.details, { reason: "evaluator_crashed", instance: "/do/0/a" });
});

test("a call's texts are jq in loose mode, and the address must still be on an allowed host", async () => {
  const prompts: unknown[] = [];
  const model = scriptedModel({ responses: ["Hello."] }, prompts);
  await execute([{ m: { call: "llm:1.0.0@default", with: { input: "Say hello to:", who: ".name" } } }], { name: "Ada" }, { model });
  assert.deepEqual(prompts, [{ input: "Say hello to:", who: "Ada" }]);
  const http = { allowedHosts: ["127.0.0.1"] };
  const error = await failure(execute([{ h: { call: "http", with: { method: "get", endpoint: ".url" } } }], { url: "https://other.test/" }, { http }));
  assert.equal(error.code, "tool_error");
});
