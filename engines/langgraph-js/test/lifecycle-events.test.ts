import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { Json } from "../src/expressions.js";
import { type LifecycleEvent, specificationError, type SpecificationEvent } from "../src/lifecycle-events.js";
import { executeLiteralWorkflow, type Invocation, type WorkflowOptions } from "../src/workflow-execution.js";
import { countingModel, definition, during, interrupt, LLM, newFile } from "./stored-runs.js";

type Shared = { type: string; data: Record<string, unknown> };
type Specified = { type: string; time: string; data: Record<string, unknown> };
type Fixture = { id: string; workflow: Json; workflows?: Json[]; received?: string[]; unordered?: boolean };
const { events: cases, specification } = JSON.parse(await readFile(new URL("../../../../tests/fixtures/invocation-identity.json", import.meta.url), "utf8")) as {
  events: (Fixture & { events: Shared[]; specification: Specified[] })[]; specification: (Fixture & { events: Specified[] })[];
};

function observer() {
  const events: LifecycleEvent[] = [];
  return { seen: events, onLifecycleEvent: (event: LifecycleEvent) => { events.push(event); } };
}

/** What the shared cases compare. Every event is checked for what differs from run to run. */
function shared(events: LifecycleEvent[]): Shared[] {
  const places = new Map<string, number>();
  return events.map(({ type, data, ...event }) => {
    const { event_id, session_id, engine, duration, ...rest } = data;
    assert.deepEqual({ ...event, time: 0 }, {
      specversion: "1.0", id: event_id, source: "urn:open-workflow-agent:lifecycle", subject: data.invocation_id, time: 0, datacontenttype: "application/json", dataschema: "urn:open-workflow-agent:schema:lifecycle:1",
    });
    assert.ok(Math.abs(Date.now() - Date.parse(event.time)) < 60_000 && event.time.endsWith("Z"));
    assert.equal(engine, "langgraph-js");
    assert.ok(session_id.length > 0);
    assert.equal(typeof duration, ["completed", "faulted", "cancelled"].includes(data.status) ? "number" : "undefined");
    if (!places.has(data.invocation_id)) places.set(data.invocation_id, places.size);
    return { type, data: {
      ...rest, invocation_id: places.get(data.invocation_id), ...(data.parent_invocation_id === undefined ? {} : { parent_invocation_id: places.get(data.parent_invocation_id) }),
    } };
  });
}

function specifiedObserver() {
  const events: SpecificationEvent[] = [];
  return { specified: events, onSpecificationEvent: (event: SpecificationEvent) => { events.push(event); } };
}

/** The events of the specification without times, and with a number for the ID of each run. */
function comparable(events: SpecificationEvent[]): Specified[] {
  const places = new Map<string, number>();
  assert.equal(new Set(events.map(({ id }) => id)).size, events.length);
  return events.map(({ type, data, id, subject, time, ...event }) => {
    assert.deepEqual(event, { specversion: "1.0", source: "urn:open-workflow-agent:lifecycle", datacontenttype: "application/json" });
    assert.match(id, /^[0-9a-f]{64}$/);
    const moments = Object.keys(data).filter((key) => key.endsWith("At"));
    const { [moments[0]]: moment, ...rest } = data as Record<string, unknown>;
    assert.deepEqual([moments.length, moment], [1, time]);
    assert.ok(Math.abs(Date.now() - Date.parse(time)) < 60_000 && time.endsWith("Z"));
    if (!places.has(subject)) places.set(subject, places.size);
    const run = type.includes(".workflow.") ? "name" : "workflow";
    const name = rest[run] as string;
    assert.ok(name.includes(subject));
    return { type, time: moments[0], data: { ...rest, [run]: name.replace(subject, `#${places.get(subject)}`) } };
  });
}

/** The events as short text, such as `TaskStarted /do/0/a`. */
const brief = (events: LifecycleEvent[]) => events.map(({ data }) => [data.event_type, data.task_reference, data.reason].filter((part) => part !== undefined).join(" "));
const byText = (left: Shared, right: Shared) => (JSON.stringify(left.data.task_reference) + left.type < JSON.stringify(right.data.task_reference) + right.type ? -1 : 1);
const inOrder = ({ unordered }: Fixture, events: Specified[]) => (unordered === true ? [...events].sort((left, right) => (JSON.stringify([left.data.task, left.type]) < JSON.stringify([right.data.task, right.type]) ? -1 : 1)) : events);
const briefly = (events: SpecificationEvent[]) => events.map(({ type, data }) => [type.slice("io.serverlessworkflow.".length, -3), data.task].filter((part) => part !== undefined).join(" "));

for (const fixture of cases) {
  test(`the events are core's: ${fixture.id}`, async (context) => {
    await during(await newFile(context), async (store) => {
      for (const type of fixture.received ?? []) store.receive({ type });
      const { seen: events, onLifecycleEvent } = observer();
      const { specified, onSpecificationEvent } = specifiedObserver();
      const options = { workflows: fixture.workflows?.map((workflow) => JSON.stringify(workflow)), onLifecycleEvent, onSpecificationEvent };
      await executeLiteralWorkflow(JSON.stringify(fixture.workflow), {}, { ...options, storage: { store, run: "r" } }).catch(() => {});
      const [found, expected] = [shared(events), fixture.events];
      assert.deepEqual(fixture.unordered === true ? found.sort(byText) : found, fixture.unordered === true ? [...expected].sort(byText) : expected);
      assert.equal(new Set(events.map(({ id }) => id)).size, events.length);
      assert.deepEqual(inOrder(fixture, comparable(specified)), inOrder(fixture, fixture.specification));
      // Without a store it is the same, and an outcome that is given again is no new run.
      const count = events.length;
      await executeLiteralWorkflow(JSON.stringify(fixture.workflow), {}, { ...options, storage: { store, run: "r" } }).catch(() => {});
      assert.equal(events.length, count);
      if (fixture.received === undefined) {
        const plain = observer();
        await executeLiteralWorkflow(JSON.stringify(fixture.workflow), {}, { ...options, onLifecycleEvent: plain.onLifecycleEvent }).catch(() => {});
        assert.deepEqual(brief(plain.seen).sort(), brief(events).sort());
      }
    });
  });
}

for (const fixture of specification) {
  test(`the events are the specification's: ${fixture.id}`, async (context) => {
    await during(await newFile(context), async (store) => {
      for (const type of fixture.received ?? []) store.receive({ type });
      const { specified, onSpecificationEvent } = specifiedObserver();
      await executeLiteralWorkflow(JSON.stringify(fixture.workflow), {}, { onSpecificationEvent, storage: { store, run: "r" } }).catch(() => {});
      assert.deepEqual(comparable(specified), fixture.events);
    });
  });
}

const LONG = { wait: { seconds: 20 } };
const SET = { set: { x: 1 } };
const STATUS = { raise: { error: { type: "about:blank", status: 500 } } };

test("a task that is stopped is cancelled", async () => {
  const run = async (tasks: object[], fields: object = {}) => {
    const { seen: events, onLifecycleEvent } = observer();
    await executeLiteralWorkflow(definition(tasks, fields), {}, { onLifecycleEvent }).catch(() => {});
    return brief(events).filter((event) => !event.includes("Started") && !event.includes("Waiting"));
  };
  const branches = (other: object, compete = false) => [{ f: { fork: { compete, branches: [{ a: LONG }, { b: other }] } } }];
  const [a, b] = ["/do/0/f/fork/branches/0/a", "/do/0/f/fork/branches/1/b"];
  assert.deepEqual(await run(branches(SET, true)), [`TaskCompleted ${b}`, `TaskCancelled ${a} cancelled`, "TaskCompleted /do/0/f", "WorkflowCompleted"]);
  assert.deepEqual(await run(branches(STATUS)), [`TaskFaulted ${b}`, `TaskCancelled ${a} cancelled`, "TaskFaulted /do/0/f", "WorkflowFaulted"]);
  assert.deepEqual(await run(branches({ ...SET, then: "end" })), [`TaskCompleted ${b}`, `TaskCancelled ${a} workflow_end`, "TaskCompleted /do/0/f", "WorkflowCompleted"]);
  // The task whose own time is over has failed; a time limit around it stops it. That limit
  // leaves a slow machine the time to start the task, which is not cancelled otherwise.
  assert.deepEqual(await run([{ w: { ...LONG, timeout: { after: { milliseconds: 30 } } } }]), ["TaskFaulted /do/0/w", "WorkflowFaulted"]);
  assert.deepEqual(await run([{ w: LONG }], { timeout: { after: { seconds: 1 } } }), ["TaskCancelled /do/0/w cancelled", "WorkflowFaulted"]);
  assert.deepEqual(await run([{ o: { do: [{ w: LONG }], timeout: { after: { seconds: 1 } } } }]), ["TaskCancelled /do/0/o/do/0/w cancelled", "TaskFaulted /do/0/o", "WorkflowFaulted"]);
});

test("a child that is stopped is cancelled", async () => {
  const { seen: events, onLifecycleEvent } = observer();
  const child = definition([{ w: LONG }], {}, "child");
  const start = { run: { workflow: { namespace: "tests", name: "child", version: "1.0.0" } } };
  await assert.rejects(executeLiteralWorkflow(definition([{ c: start }], { timeout: { after: { seconds: 1 } } }), {}, { workflows: [child], onLifecycleEvent }));
  assert.deepEqual(events.map(({ data }) => [data.event_type, data.workflow_name]), [
    ["WorkflowStarted", "stored"], ["TaskStarted", "stored"], ["WorkflowStarted", "child"], ["TaskStarted", "child"], ["TaskWaiting", "child"], ["WorkflowWaiting", "child"],
    ["TaskCancelled", "child"], ["WorkflowCancelled", "child"], ["TaskCancelled", "stored"], ["WorkflowFaulted", "stored"],
  ]);
});

test("a run that is cancelled ends with that event", async (context) => {
  await during(await newFile(context), async (store) => {
    const { seen: events, onLifecycleEvent } = observer();
    const { specified, onSpecificationEvent } = specifiedObserver();
    const run = executeLiteralWorkflow(definition([{ w: LONG }]), {}, { storage: { store, run: "r" }, onLifecycleEvent, onSpecificationEvent });
    while (!brief(events).includes("WorkflowWaiting /do/0/w")) await pause(5);
    store.cancel("r");
    await assert.rejects(run);
    assert.deepEqual(brief(events).slice(-2), ["TaskCancelled /do/0/w cancelled", "WorkflowCancelled cancelled"]);
    assert.deepEqual(events.at(-1)!.data.error, { code: "invocation_cancelled" });
    assert.deepEqual(briefly(specified).slice(-2), ["task.cancelled /do/0/w", "workflow.cancelled"]);
    assert.equal(specified.at(-1)!.data.error, undefined);
  });
});

test("a run that goes on starts again with its unfinished tasks", { timeout: 30_000 }, async (context) => {
  const path = await newFile(context);
  const source = (seconds: number) => definition([{ a: { call: LLM, with: { ask: "a" } } }, { o: { do: [{ w: { wait: { seconds } } }] } }]);
  const first = { ...observer(), ...specifiedObserver() };
  await interrupt(path, source(1), { onLifecycleEvent: first.onLifecycleEvent, onSpecificationEvent: first.onSpecificationEvent });
  // What the store stopped has no end: it goes on.
  assert.deepEqual(brief(first.seen), ["WorkflowStarted", "TaskStarted /do/0/a", "TaskCompleted /do/0/a", "TaskStarted /do/1/o", "TaskStarted /do/1/o/do/0/w", "TaskWaiting /do/1/o/do/0/w", "WorkflowWaiting /do/1/o/do/0/w"]);
  await pause(1100);
  const second = { ...observer(), ...specifiedObserver() };
  const { onLifecycleEvent, onSpecificationEvent } = second;
  await during(path, (store) => executeLiteralWorkflow(source(1), {}, { model: countingModel().model, onLifecycleEvent, onSpecificationEvent, storage: { store, run: "r" } }));
  assert.deepEqual(brief(second.seen), [
    "WorkflowStarted", "TaskStarted /do/1/o", "TaskStarted /do/1/o/do/0/w", "WorkflowResumed /do/1/o/do/0/w wait_elapsed", "TaskCompleted /do/1/o/do/0/w", "TaskCompleted /do/1/o", "WorkflowCompleted",
  ]);
  assert.equal(second.seen[0].data.invocation_id, first.seen[0].data.invocation_id);
  // In the form of the specification what is told again is the same event, with the time that it had.
  const again = ["workflow.started", "task.created /do/1/o", "task.started /do/1/o", "task.created /do/1/o/do/0/w", "task.started /do/1/o/do/0/w"];
  assert.deepEqual(briefly(second.specified), [...again, "task.completed /do/1/o/do/0/w", "task.completed /do/1/o", "workflow.completed"]);
  assert.deepEqual(second.specified.slice(0, 5), first.specified.filter((event) => again.includes(briefly([event])[0])));
  assert.equal(new Set([...first.specified, ...second.specified].map(({ id }) => id)).size, first.specified.length + 3);
});

test("events hold no data of the workflow, and what their observer throws is ignored", async () => {
  const secret = "s3cret";
  const { seen: events, onLifecycleEvent } = observer();
  const { specified, onSpecificationEvent } = specifiedObserver();
  const order: string[] = [];
  const options: WorkflowOptions = {
    user: secret, onInvocation: ({ invocationId }: Invocation) => { order.push(invocationId); },
    onLifecycleEvent: (event) => {
      order.push(event.data.event_type);
      onLifecycleEvent(event);
      throw new Error("observer");
    },
    onSpecificationEvent: (event) => {
      onSpecificationEvent(event);
      throw new Error("observer");
    },
  };
  const tasks = [{ a: { set: { x: "${ .q }" } } }, { b: { raise: { error: { type: "about:blank", status: 500, title: secret, detail: secret } } } }];
  await assert.rejects(executeLiteralWorkflow(definition(tasks), { q: secret }, options));
  assert.equal(events.length, 6);
  assert.deepEqual(order.slice(0, 2), [events[0].subject, "WorkflowStarted"]);
  assert.ok(!JSON.stringify([events, specified]).includes(secret));
  assert.deepEqual(specified.at(-1)!.data.error, { type: "about:blank", status: 500, instance: "/do/1/b" });
});

test("an error always has the type and the status that the specification requires", () => {
  const runtime = "https://serverlessworkflow.io/spec/1.0.0/errors/runtime";
  assert.deepEqual(specificationError({ type: "a", status: 404, instance: "/do/0/a", title: "t", detail: "d" }), { type: "a", status: 404, instance: "/do/0/a" });
  assert.deepEqual(specificationError({}), { type: runtime, status: 500 });
  for (const type of ["", 1, null, "x".repeat(2049)]) assert.equal(specificationError({ type, status: 404 }).type, runtime);
  assert.equal(specificationError({ type: "\u{1F600}".repeat(2048) }).type.length, 4096);
  for (const status of ["404", 404.5, true, null, 2 ** 53]) assert.equal(specificationError({ type: "a", status }).status, 500);
});
