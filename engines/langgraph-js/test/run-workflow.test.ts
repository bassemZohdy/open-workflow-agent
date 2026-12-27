import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { WorkflowModel } from "../src/model-call.js";
import { type Address, WorkflowCatalog } from "../src/workflow-catalog.js";
import { WorkflowDefinitionError } from "../src/workflow-definition.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";
import { type HttpCase, withServer } from "./http-server.js";
import { actingHost, readFixture, scriptedModel } from "./scripted-host.js";

type Fixture = HttpCase & {
  id: string; workflows: object[]; tasks: unknown[]; workflow?: object; input: unknown;
  responses?: unknown[] | "lost"; prompts?: unknown[]; output?: unknown; error?: unknown; operations?: number[];
};

const fixtures = await readFixture<Fixture[]>("javascript-run-workflow.json");
const LLM = "llm:1.0.0@default";
const SOON = { timeout: 15_000 };
const FAILURE = { raise: { error: { type: "https://errors.test/x", status: 418 } } };

function definition(name: string, tasks: unknown[], fields: object = {}, version = "1.0.0"): string {
  return JSON.stringify({ document: { dsl: "1.0.3", namespace: "lib", name, version }, do: tasks, ...fields });
}

function child(name = "child", input?: unknown, settings: object = {}) {
  return { run: { workflow: { namespace: "lib", name, version: "1.0.0", ...(input === undefined ? {} : { input }) }, ...settings } };
}

const execute = (tasks: unknown[], workflows: string[], options: WorkflowOptions = {}, input: unknown = {}) =>
  executeLiteralWorkflow(definition("parent", tasks), input, { ...options, workflows });

async function failure(work: Promise<unknown>) {
  const error = await work.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict();
}

/** Every ID in a result as the fixtures write it. */
const settled = (value: unknown): unknown => JSON.parse(
  JSON.stringify(value).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "@invocation"));

for (const recorded of fixtures) {
  test(`child workflow matches shared fixture: ${recorded.id}`, SOON, () => withServer(recorded, async (fixture, http, seen = []) => {
    const prompts: unknown[] = [];
    const { responses = [] } = fixture;
    const model = scriptedModel(responses === "lost" ? { unresolved: "transport_failure" } : { responses }, prompts);
    const run = executeLiteralWorkflow(definition("parent", fixture.tasks, fixture.workflow), fixture.input, {
      model, http, workflows: fixture.workflows.map((workflow) => JSON.stringify(workflow)),
    });
    if (fixture.error === undefined) assert.deepEqual(settled(await run), { status: "completed", output: fixture.output });
    else assert.deepEqual(settled(await failure(run)), fixture.error);
    assert.deepEqual(prompts, fixture.prompts ?? []);
    const keys = seen.map(({ operation }) => operation);
    assert.deepEqual(keys.map((key) => keys.indexOf(key)), fixture.operations ?? []);
  }));
}

test("a child gets and returns data with its keys in order, and its error has core's order", async () => {
  const made = "${ {z: 1, a: {y: 1, b: 2}} }";
  const text = '{"z":1,"a":{"y":1,"b":2}}';
  const read = definition("child", [{ a: { set: { data: "${ tojson }", input: "${ $workflow.input | tojson }" } } }]);
  assert.deepEqual((await execute([{ m: { set: made } }, { c: child() }], [read])).output, { data: text, input: text });
  assert.equal((await execute([{ c: child() }, { r: { set: "${ tojson }" } }], [definition("child", [{ a: { set: made } }])])).output, text);
  const caught = [{ t: { try: [{ c: child() }], catch: { do: [{ h: { set: "${ $error | keys_unsorted }" } }] } } }];
  assert.deepEqual((await execute(caught, [definition("child", [{ a: FAILURE }])])).output,
    ["code", "message", "invocation_id", "error", "instance", "status", "type", "title", "detail"]);
});

test("the invocation in a child's failure is the one the child saw", async () => {
  const work = [{ a: { set: "${ $workflow.id }" } }, { m: { call: LLM } }, { b: FAILURE }];
  const model: WorkflowModel & { ids: unknown[] } = { ids: [], async complete(prompt) { this.ids.push(prompt); return prompt; } };
  const caught = [{ t: { try: [{ c: child() }], catch: { do: [{ h: { set: "${ $error.invocation_id }" } }] } } }];
  const { output } = await execute(caught, [definition("child", work)], { model });
  assert.deepEqual(model.ids, [output]);
});

test("every other way to run something is rejected before the run", async () => {
  const seen: unknown[] = [];
  const before = { m: { call: LLM } };
  const options = { model: scriptedModel({ responses: ["never"] }, seen) };
  const echo = [definition("child", [{ a: { set: { v: 0 } } }])];
  for (const [task, reference] of [
    [child("child", undefined, { await: false }), "/run/await"], [child("child", undefined, { return: "all" }), "/run/return"],
    [{ run: { shell: { command: "ls" } } }, "/run"], [{ run: { script: { language: "js", code: "1" } } }, "/run"], [{ run: { container: { image: "a" } } }, "/run"],
  ] as const) {
    assert.deepEqual(await failure(execute([before, { c: task }], echo, options)), {
      code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile", details: { reference: `/do/1/c${reference}` },
    });
  }
  const { code, details } = await failure(execute([before, { c: child("child", { v: "${ $nobody }" }) }], echo, options));
  assert.deepEqual([code, details], ["expression_error", { reference: "/do/1/c/run/workflow/input" }]);
  assert.deepEqual(seen, []);
});

test("a registered workflow that cannot run here is rejected before the run, although nothing starts it", async () => {
  const echo = definition("child", [{ a: { set: { v: 0 } } }]);
  const metadata = (owa: object) => JSON.stringify({ document: { dsl: "1.0.3", namespace: "lib", name: "events", version: "1.0.0", metadata: { owa } }, do: [{ a: { set: { v: 0 } } }] });
  const streams = metadata({ nativeExtensions: [{ name: "langgraph.streams", version: "1.0.0" }] });
  const profile = "feature is outside the JavaScript literal execution profile";
  for (const [workflow, code, message, reference] of [
    [definition("other", [{ a: { call: LLM } }]), "unsupported_workflow_feature", profile, { reference: "/do/0/a" }],
    [definition("other", [{ a: { set: "${ $x }" } }]), "expression_error", "invalid jq expression", { reference: "/do/0/a/set" }],
    [definition("child", [{ a: { set: { v: 1 } } }]), "workflow_semantic_error", "registered workflow version is immutable", { reference: "/document/version" }],
    [streams, "unsupported_workflow_feature", "required native workflow extension is not supported by the selected engine", { extension: "langgraph.streams@1.0.0" }],
  ] as const) {
    const refused = failure(execute([{ a: { set: { v: 0 } } }], [echo, workflow], { onObservation: () => assert.fail("nothing runs") }));
    assert.deepEqual(await refused, { code, message: `workflows[1]: ${message}`, details: reference });
  }
  const invalid = execute([{ a: { set: { v: 0 } } }], [echo, echo, "do: 1"]);
  await assert.rejects(invalid, (error) => error instanceof WorkflowDefinitionError && error.message.startsWith("workflows[2]: "));
  await assert.rejects(execute([{ a: { set: { v: 0 } } }], Array.from({ length: 257 }, () => echo)), RangeError);
  await assert.rejects(execute([{ a: { set: { v: 0 } } }], [{} as string]), RangeError);
});

test("one run starts at most a thousand workflows, counted over all of them", { timeout: 60_000 }, async () => {
  const loop = (count: number, task: object) => ({ l: { for: { in: `\${ [range(${count})] }` }, do: [{ c: task }] } });
  const workflows = [definition("child", [{ a: { set: { v: 0 } } }]), definition("mid", [loop(248, child())])];
  const { output } = await execute([loop(4, child("mid"))], workflows);
  assert.deepEqual(output, { v: 0 }); // Four with 248 children each: 996.
  const { message, details } = await failure(execute([loop(4, child("mid")), loop(5, child())].map((task, index) => ({ [`s${index}`]: { do: [task] } })), workflows));
  assert.deepEqual([message, details], ["child workflow execution budget exhausted", { max_depth: 32, max_children: 1000, instance: "/do/1/s1/do/0/l/do/0/c" }]);
  const { maxChildren, maxChildDepth, maxWorkflows, runs } = literalExecutionCapabilities();
  assert.deepEqual([maxChildren, maxChildDepth, maxWorkflows, runs], [1000, 32, 256, ["workflow"]]);
});

test("a failure or output that is nested too deeply is replaced, as in core", async () => {
  const steps = [{ s: { switch: [{ more: { when: "${ .n > 0 }", then: "again" } }, { stop: { then: "bad" } }] } }, { again: child("child", { n: "${ .n - 1 }" }) }, { bad: FAILURE }];
  const nesting = async (n: number) => {
    let error = await failure(execute([{ c: child() }], [definition("child", steps)], {}, { n })) as unknown as { message: string; details: { error?: never } };
    let levels = 0;
    for (; error.details.error !== undefined; levels++) error = error.details.error;
    return [levels, error.message];
  };
  assert.deepEqual(await nesting(29), [30, "https://errors.test/x"]);
  assert.deepEqual(await nesting(31), [1, "invocation state could not be stored"]);
  const deep = (levels: number) => definition("child", [{ a: { set: `\${ reduce range(${levels}) as $i (1; {a: .}) }` } }]);
  assert.equal((await execute([{ c: child() }, { r: { set: "${ [.. | objects] | length }" } }], [deep(63)])).output, 63);
  const { details } = await failure(execute([{ c: child() }], [deep(64)]));
  assert.deepEqual(settled(details), { invocation_id: "@invocation", error: { code: "workflow_execution_error", message: "invocation state could not be stored", details: {} }, instance: "/do/0/c" });
});

test("a branch that fails stops the child of another branch", SOON, async () => {
  const { seen, options } = actingHost();
  const ask = (act: string, after = 0) => ({ call: LLM, with: { act, after } });
  const branches = [{ a: child() }, { b: ask("fail", 1) }];
  const { code, details } = await failure(execute([{ f: { fork: { branches } } }], [definition("child", [{ m: ask("hold") }, { n: ask("answer") }])], options));
  assert.deepEqual([code, details], ["model_error", { instance: "/do/0/f/fork/branches/1/b" }]);
  assert.deepEqual([seen.calls.sort(), seen.cancelled], [["fail", "hold"], 1]);
});

test("a time limit around a child names the task that started it, not the call inside", SOON, async () => {
  const { seen, options } = actingHost();
  const hold = definition("child", [{ m: { call: LLM, with: { act: "hold", after: 0 } } }]);
  const middle = definition("middle", [{ c: child() }]);
  const caught = { try: [{ c: { ...child("middle"), timeout: { after: { milliseconds: 1000 } } } }], catch: { do: [{ h: { set: "caught" } }] } };
  assert.deepEqual(await failure(execute([{ t: caught }], [hold, middle], options)), {
    code: "workflow_execution_error", message: "workflow action exceeded a deadline with an unresolved execution intent", details: { instance: "/do/0/t/try/0/c" },
  });
  assert.deepEqual([seen.calls, seen.cancelled], [["hold"], 1]);
});

test("a child does not start once the time is over", SOON, async () => {
  const seen: unknown[] = [];
  const spin = { set: { v: "${ reduce range(300000) as $i (0; . + 1) }" } };
  const slow = { d: { do: [{ a: spin }, { c: child() }], timeout: { after: { milliseconds: 1 } } } };
  const guard = [{ t: { try: [slow], catch: { do: [{ h: { set: "${ $error.message }" } }] } } }];
  const { output } = await execute(guard, [definition("child", [{ m: { call: LLM } }])], { model: scriptedModel({ responses: ["never"] }, seen) });
  assert.deepEqual([output, seen], ["task d timed out", []]);
});

test("a child starts no other task once the time is over, even while the timer is blocked", SOON, async () => {
  let calls = 0;
  const model: WorkflowModel = {
    async complete() {
      for (const start = performance.now(); performance.now() - start < 1300;);
      return ++calls;
    },
  };
  const call = { call: LLM };
  const limited = { ...child(), timeout: { after: { milliseconds: 1000 } } };
  const { details } = await failure(execute([{ c: limited }], [definition("child", [{ a: call }, { b: call }])], { model })) as { details: object };
  assert.deepEqual([details, calls], [{ instance: "/do/0/c" }, 1]);
});

test("a child that exhausts jq fails the whole run and is not caught", async () => {
  const exhausting = definition("child", [{ a: { set: '${ reduce range(30) as $i ("x"; . + .) | length }' } }]);
  const { details } = await failure(execute([{ t: { try: [{ c: child() }], catch: { do: [{ h: { set: "caught" } }] } } }], [exhausting]));
  assert.deepEqual(details, { reason: "evaluator_crashed", instance: "/do/0/t/try/0/c" });
});

test("runs at the same time keep their workflows and counts apart", SOON, async () => {
  const model: WorkflowModel = { async complete(prompt) { await pause(5); return prompt; } };
  const outputs = await Promise.all([1, 2, 3].map(async (value) =>
    (await execute([{ c: child("child", { value }) }], [definition("child", [{ m: { call: LLM } }, { s: { set: { from: value, got: "${ .value }" } } }])], { model })).output));
  assert.deepEqual(outputs, [1, 2, 3].map((value) => ({ from: value, got: value })));
});

test("the latest version follows semantic precedence, also beyond the integers of JavaScript", () => {
  const catalog = new WorkflowCatalog<string>();
  const at = (version: string): Address => ({ namespace: "lib", name: "child", version });
  const order = [
    "1.0.0-0", "1.0.0-9007199254740993", "1.0.0-9007199254740994", "1.0.0-A", "1.0.0-a", "1.0.0-a.0", "1.0.0-a.a", "1.0.0-a.a.0", "1.0.0-a-b", "1.0.0",
    "1.0.9", "1.0.10", "1.9.0", "1.10.0", "9007199254740993.0.0", "9007199254740994.0.0", "10000000000000000.0.0",
  ];
  assert.equal(catalog.find(at("latest")), "missing");
  // Each is added after the ones below it, and then after the ones above it.
  for (const version of order) {
    assert.equal(catalog.register(at(version), version, version), undefined);
    assert.equal(catalog.find(at("latest")), version);
  }
  const reversed = new WorkflowCatalog<string>();
  for (const version of [...order].reverse()) reversed.register(at(version), version, version);
  assert.equal(reversed.find(at("latest")), order.at(-1));
  for (const version of ["1", "1.0", "01.0.0", "1.0.0-01", "1.0.0-", "1.0.0+", "v1.0.0", "1.0.0\n", "latest", `1.0.0-${"a".repeat(251)}`]) {
    assert.equal(catalog.register(at(version), version, version), "workflow catalog requires a valid bounded semantic version", version);
  }
  assert.equal(catalog.register(at(`1.0.0-${"a".repeat(250)}`), "", ""), undefined);
  assert.equal(catalog.find({ namespace: "lib\",\"child", name: "", version: "1.0.0" }), "missing");
});
