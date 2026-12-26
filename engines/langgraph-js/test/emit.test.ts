import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { EventRejectedError, type EventOptions, type WorkflowEvent } from "../src/event-publication.js";
import { WorkflowDefinitionError } from "../src/workflow-definition.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";
import { masked, recordingEvents } from "./event-host.js";
import { readFixture } from "./scripted-host.js";

type Fixture = {
  id: string; tasks: unknown[]; workflow?: object; workflows?: object[]; input: unknown;
  output?: unknown; error?: unknown; events: unknown[];
};
type Publish = NonNullable<EventOptions["events"]>["publish"];

const SOON = { timeout: 15_000 };
const EMIT = { emit: { event: { with: { type: "a.b", data: { n: 1 } } } } };
const HANDLED = { do: [{ h: { set: { handled: true } } }] };

function definition(tasks: unknown[], name = "emit", fields: object = {}): string {
  return JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name, version: "1.0.0" }, do: tasks, ...fields });
}

const execute = (tasks: unknown[], publish: Publish, options: WorkflowOptions = {}) =>
  executeLiteralWorkflow(definition(tasks), {}, { events: { publish }, ...options });

async function failure(work: Promise<unknown>) {
  const error = await work.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict();
}

const unresolved = (reason: string, instance: string) => ({
  code: "workflow_execution_error", message: "event publication outcome remains unresolved", details: { reason, instance },
});

for (const fixture of await readFixture<Fixture[]>("javascript-emit.json")) {
  test(`emit matches shared fixture: ${fixture.id}`, SOON, async () => {
    const { published, events } = recordingEvents();
    const run = executeLiteralWorkflow(definition(fixture.tasks, fixture.id, fixture.workflow), fixture.input, {
      events, workflows: (fixture.workflows ?? []).map((workflow) => JSON.stringify(workflow)),
    });
    if (Object.hasOwn(fixture, "output")) assert.deepEqual(masked((await run).output), fixture.output);
    else if (fixture.error !== undefined) assert.deepEqual(await failure(run), fixture.error);
    else await assert.rejects(run, (error) => error instanceof WorkflowDefinitionError && error.message.startsWith("schema validation failed"));
    assert.deepEqual(masked(published), fixture.events);
  });
}

test("emit is rejected before anything runs if the host publishes no events", async () => {
  let called = false;
  const model = { async complete() { called = true; return "x"; } };
  const error = await failure(executeLiteralWorkflow(definition([{ m: { call: "llm:1.0.0@default" } }, { e: EMIT }]), {}, { model }));
  assert.deepEqual([error.code, error.details, called], ["unsupported_workflow_feature", { reference: "/do/1/e" }, false]);
  const { tasks, emitRequires } = literalExecutionCapabilities();
  assert.ok(tasks.includes("emit") && emitRequires === "host_events");
});

test("the workflow continues once the event is published", SOON, async () => {
  const order: string[] = [];
  const publish: Publish = async ({ type }) => {
    order.push(`${type} starts`);
    await pause(5);
    order.push(`${type} ends`);
  };
  const event = (type: string) => ({ emit: { event: { with: { type } } } });
  await execute([{ a: event("one") }, { b: event("two") }], publish);
  assert.deepEqual(order, ["one starts", "one ends", "two starts", "two ends"]);
});

test("a workflow can catch that the host refused an event, with the host's message", async () => {
  const publish: Publish = async () => { throw new EventRejectedError("the topic is closed"); };
  assert.deepEqual(await failure(execute([{ e: EMIT }], publish)),
    { code: "event_validation_error", message: "the topic is closed", details: { instance: "/do/0/e" } });
  const { output } = await execute([{ t: { try: [{ e: EMIT }], catch: { errors: { with: { status: 400 } }, ...HANDLED } } }], publish);
  assert.deepEqual(output, { handled: true });
});

test("an event that may have been published is not repeated or caught, and hides the host's error", async () => {
  let calls = 0;
  const publish: Publish = async () => { calls++; throw new Error("private broker detail"); };
  const tasks = [{ t: { try: [{ e: EMIT }], catch: { retry: { limit: { attempt: { count: 3 } } }, ...HANDLED } } }];
  assert.deepEqual(await failure(execute(tasks, publish)), unresolved("transport_failure", "/do/0/t/try/0/e"));
  assert.equal(calls, 1);
});

test("a publication that takes too long is told to stop and has an unknown outcome", SOON, async () => {
  let stopped = false;
  const publish: Publish = (_, { signal }) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { stopped = true; resolve(); });
  });
  assert.deepEqual(await failure(execute([{ e: EMIT }], publish, { eventTimeoutMs: 20 })), unresolved("timeout", "/do/0/e"));
  assert.equal(stopped, true);
});

test("a task's time limit during a publication leaves its outcome unknown", SOON, async () => {
  const publish: Publish = (_, { signal }) => new Promise((resolve) => { signal.addEventListener("abort", () => resolve()); });
  const tasks = [{ t: { try: [{ e: { ...EMIT, timeout: { after: { milliseconds: 20 } } } }], catch: HANDLED } }];
  assert.deepEqual(await failure(execute(tasks, publish)), {
    code: "workflow_execution_error", message: "workflow action exceeded a deadline with an unresolved execution intent",
    details: { instance: "/do/0/t/try/0/e" },
  });
});

test("a failed fork branch stops the publication of another one", SOON, async () => {
  let begun = () => {};
  const started = new Promise<void>((resolve) => { begun = resolve; });
  let stopped = false;
  const publish: Publish = async ({ type }, { signal }) => {
    if (type === "refused") {
      await started;
      throw new EventRejectedError("refused");
    }
    begun();
    await new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve()); });
    stopped = true;
  };
  const refused = { emit: { event: { with: { type: "refused" } } } };
  const error = await failure(execute([{ f: { fork: { branches: [{ a: refused }, { b: EMIT }] } } }], publish));
  assert.deepEqual([error.message, stopped], ["refused", true]);
});

test("what the host does with an event does not change the run", async () => {
  const publish: Publish = async (event) => { (event.data as { n: number }).n = 2; };
  const { output } = await executeLiteralWorkflow(definition([
    { e: EMIT }, { all: { emit: { event: { with: { type: "all", data: "${ . }" } } } } },
    { d: { set: { n: "${ [.n, $workflow.definition.do[0].e.emit.event.with.data.n] }" } } },
  ]), { n: 1 }, { events: { publish } });
  assert.deepEqual(output, { n: [1, 1] });
});

test("time can be an expression, but a literal one must be a date and time", async () => {
  // Core's schema check differs here: it takes any text and no expression.
  const { published, events } = recordingEvents();
  const at = (time: string) => executeLiteralWorkflow(
    definition([{ e: { emit: { event: { with: { type: "t", time } } } } }]), { at: "2026-01-02T03:04:05Z", none: null, number: 5 }, { events });
  await at("${ .at }");
  await at("${ .none }");
  assert.deepEqual(published.map(({ time }) => masked(time)), ["2026-01-02T03:04:05Z", "@now"]);
  assert.equal((await failure(at("${ .number }"))).code, "event_validation_error");
  await assert.rejects(at("yesterday"), WorkflowDefinitionError);
});

test("a generated time is the current one", async () => {
  let event: WorkflowEvent | undefined;
  const before = Date.now();
  await execute([{ e: EMIT }], async (published) => { event = published; });
  const time = Date.parse(event!.time);
  assert.ok(time >= before && time <= Date.now());
});

test("the host's function runs in the context the host called from, with its own `this`", async () => {
  const caller = new AsyncLocalStorage<string>();
  const seen: unknown[] = [];
  const events = { name: "bus", async publish(this: { name: string }) { seen.push(this.name, caller.getStore()); } };
  await caller.run("host", () => executeLiteralWorkflow(definition([{ d: { do: [{ e: EMIT }] } }]), {}, { events }));
  assert.deepEqual(seen, ["bus", "host"]);
});

test("invalid host options are refused", async () => {
  await assert.rejects(executeLiteralWorkflow(definition([{ e: EMIT }]), {}, { events: {} as never }), TypeError);
  for (const eventTimeoutMs of [0, 1.5, 120_001]) await assert.rejects(execute([{ e: EMIT }], async () => {}, { eventTimeoutMs }), RangeError);
});
