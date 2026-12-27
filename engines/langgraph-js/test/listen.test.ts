import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { EventRejectedError } from "../src/event-publication.js";
import type { Json } from "../src/expressions.js";
import { WorkflowStore } from "../src/run-store.js";
import { WorkflowDefinitionError } from "../src/workflow-definition.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";
import { scripted, serving } from "./http-server.js";
import { readFixture } from "./scripted-host.js";
import { countingModel, definition, during, execute, LLM, newFile, outcome, refused } from "./stored-runs.js";

type Received = Parameters<WorkflowStore["receive"]>[0];
type Fixture = {
  id: string; tasks: unknown[]; workflow?: object; workflows?: object[]; input: unknown; received?: Received[];
  refused?: string[]; output?: unknown; error?: unknown;
};

const SOON = { timeout: 30_000 };
const one = (type: string, more: object = {}) => ({ listen: { to: { one: { with: { type, ...more } } } } });
const until = (type: string, end: string) => ({ listen: { to: { any: [{ with: { type } }], until: { one: { with: { type: end } } } } } });
const event = (type: string, data: Json, id?: string): Received => ({ type, data, source: "urn:test", ...(id === undefined ? {} : { id }) });
const rejection = (message: string) => (error: unknown) => error instanceof EventRejectedError && error.message === message;
const INVALID = rejection("event envelope is invalid or exceeds configured bounds");

/** Whether the run still waits, once everything that can go on has gone on. */
async function waits(run: Promise<unknown>): Promise<boolean> {
  return Promise.race([run.then(() => false, () => false), pause(150, true)]);
}

for (const fixture of await readFixture<Fixture[]>("javascript-listen.json")) {
  test(`listen matches shared fixture: ${fixture.id}`, SOON, async (context) => during(await newFile(context), async (store) => {
    const messages: string[] = [];
    for (const received of fixture.received ?? []) {
      try {
        store.receive(received);
      } catch (error) {
        assert.ok(error instanceof EventRejectedError);
        messages.push(error.message);
      }
    }
    assert.deepEqual(messages, fixture.refused ?? []);
    const { tasks, workflow, id, input, workflows = [] } = fixture;
    const run = execute(store, definition(tasks, workflow, id), {
      events: { publish: async (published) => { store.receive(published); } }, workflows: workflows.map((child) => JSON.stringify(child)),
    }, input);
    if (Object.hasOwn(fixture, "output")) assert.deepEqual((await run).output, fixture.output);
    else if (fixture.error !== undefined) {
      const error = await run.then(() => undefined, (reason: unknown) => reason);
      assert.ok(error instanceof WorkflowExecutionError, String(error));
      assert.deepEqual(error.asDict(), fixture.error);
    } else await assert.rejects(run, (error) => error instanceof WorkflowDefinitionError && error.message.startsWith("schema validation failed"));
  }));
}

test("listen is rejected before anything runs if the run is not stored", async () => {
  const { calls, model } = countingModel();
  const error = (reference: string, message = "") => ({ error: { code: "unsupported_workflow_feature", message: `${message}feature is outside the JavaScript literal execution profile`, details: { reference } } });
  assert.deepEqual(await outcome(executeLiteralWorkflow(definition([{ m: { call: LLM } }, { l: one("a") }]), {}, { model })), error("/do/1/l"));
  assert.deepEqual(await outcome(executeLiteralWorkflow(definition([{ m: { call: LLM } }]), {}, { model, workflows: [definition([{ l: one("a") }])] })), error("/do/0/l", "workflows[0]: "));
  assert.deepEqual(calls, []);
  const { tasks, listenRequires } = literalExecutionCapabilities();
  assert.ok(tasks.includes("listen") && listenRequires === "host_store");
});

test("`$event` is rejected in every mode, because core also shows it to later tasks", async (context) => during(await newFile(context), async (store) => {
  const code = async (tasks: unknown[], fields?: object) => ((await outcome(execute(store, definition(tasks, fields)))) as { error: { code: string } }).error.code;
  for (const task of [{ ...one("a"), output: { as: "${ $event }" } }, { ...one("a"), foreach: { output: { as: "${ $event }" } } }, { listen: { to: { any: [{ with: { type: "a" } }], until: "${ $event.data }" } } }]) {
    assert.equal(await code([{ l: task }]), "unsupported_workflow_feature");
  }
  assert.equal(await code([{ l: one("a") }, { s: { set: { v: "$event.type" } } }], { evaluate: { mode: "loose" } }), "unsupported_workflow_feature");
}));

test("a listener takes events when they arrive, each one before the next is looked at", SOON, async (context) => during(await newFile(context), async (store) => {
  const { calls, model } = countingModel();
  const run = execute(store, definition([{ l: { ...until("part", "end"), foreach: { do: [{ ask: { call: LLM, with: { ask: "${ . }" } } }], output: { as: "${ .said.ask }" } } } }]), { model });
  assert.ok(await waits(run));
  store.receive(event("other", 0));
  store.receive(event("part", 1));
  while (calls.length === 0) await pause(5);
  assert.ok(await waits(run));
  assert.deepEqual(calls, [{ ask: 1 }]);
  store.receive(event("part", 2));
  store.receive(event("end", 9));
  assert.deepEqual((await run).output, [1, 2]);
  assert.deepEqual(calls, [{ ask: 1 }, { ask: 2 }]);
}));

test("a listener reads all the events that are waiting, however many", SOON, async (context) => during(await newFile(context), async (store) => {
  for (let index = 0; index < 300; index++) store.receive(event("other", index));
  store.receive(event("a", 1));
  assert.deepEqual((await execute(store, definition([{ l: one("a") }]))).output, [1]);
}));

test("a branch that has lost takes no more events", SOON, async (context) => during(await newFile(context), async (store) => {
  // Together these take much longer than the wait of the other branch, and the last one fits.
  for (let index = 0; index < 60; index++) store.receive(event("a", index));
  const slow = { listen: { to: { one: { with: { type: "a", data: "${ . == ([range(20000)] | length) - 19941 }" } } } } };
  const source = definition([
    { race: { fork: { compete: true, branches: [{ slow }, { quick: { wait: { milliseconds: 100 } } }] } } }, { rest: { wait: { milliseconds: 1500 } } }, { l: one("a", { data: 59 }) },
  ]);
  assert.deepEqual((await execute(store, source)).output, [59]);
}));

test("the requests for two events are not repetitions of each other", SOON, async (context) => during(await newFile(context), async (store) => {
  store.receive(event("a", 1));
  store.receive(event("b", 2));
  const { seen, listener } = scripted([{ body: "{}" }]);
  await serving(listener, (port) => execute(store, definition([{ l: {
    listen: { to: { all: [{ with: { type: "a" } }, { with: { type: "b" } }] } },
    foreach: { do: [{ request: { call: "http", with: { method: "post", endpoint: `http://127.0.0.1:${port}/`, body: {} } } }] },
  } }]), { http: { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true } }));
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0].operation, seen[1].operation);
}));

test("every run gets every event, and one that starts later gets the earlier ones", SOON, async (context) => during(await newFile(context), async (store) => {
  const source = definition([{ a: one("a") }, { b: { ...one("a"), output: { as: "${ [$input[0], .[0]] }" } } }]);
  const early = execute(store, source, {}, {}, "early");
  store.receive(event("a", 1));
  store.receive(event("a", 2));
  assert.deepEqual((await early).output, [1, 2]);
  assert.deepEqual((await execute(store, source, {}, {}, "late")).output, [1, 2]);
}));

test("the branches of a fork do not take events from each other, but what follows does not see them again", SOON, async (context) => during(await newFile(context), async (store) => {
  for (const data of [1, 2, 3]) store.receive(event("a", data));
  const slowly = { do: [{ rest: { wait: { milliseconds: 60 } } }, { m: one("a") }] };
  const source = definition([{ f: { fork: { branches: [{ l: { do: [{ x: one("a") }, { y: one("a") }] } }, { s: slowly }] } } }, { n: { ...one("a"), output: { as: "${ [$input, .] }" } } }]);
  assert.deepEqual((await execute(store, source)).output, [[[2], [1]], [3]]);
}));

test("an event that arrives while no process has the run is not lost", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ l: until("part", "end") }]);
  const store = new WorkflowStore(file);
  const stopped = assert.rejects(execute(store, source), refused("stopped"));
  store.receive(event("part", 1));
  await pause(100);
  await Promise.all([store.close(), stopped]);
  assert.throws(() => store.receive(event("part", 2)), refused("stopped"));
  await during(file, (next) => { next.receive(event("part", 2)); });
  await during(file, async (next) => {
    const run = execute(next, source);
    assert.ok(await waits(run));
    next.receive(event("end", 3));
    assert.deepEqual((await run).output, [1, 2]);
  });
});

test("a time limit goes on while no process has the run", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ t: { try: [{ d: { do: [{ m: { call: LLM } }, { l: one("a") }], timeout: { after: { milliseconds: 1000 } } } }], catch: { errors: { with: { status: 408 } }, do: [{ h: { set: { late: true } } }] } } }]);
  const store = new WorkflowStore(file);
  let started = () => {};
  const begun = new Promise<void>((resolve) => { started = resolve; });
  const model = { complete: async () => { started(); return null; } };
  const stopped = assert.rejects(execute(store, source, { model }), refused("stopped"));
  await begun;
  await Promise.all([store.close(), stopped]);
  await pause(1000);
  await during(file, async (next) => {
    next.receive(event("a", 1));
    assert.deepEqual((await execute(next, source, { model })).output, { late: true });
  });
});

test("a time limit also ends the search in many events, and other runs go on during it", SOON, async (context) => during(await newFile(context), async (store) => {
  for (let index = 0; index < 1500; index++) store.receive(event("a", index));
  // Reading all of them takes much longer than this.
  const search = outcome(execute(store, definition([{ l: { ...one("a", { data: "${ [range(3000)] | length == 0 }" }), timeout: { after: { milliseconds: 500 } } } }]), {}, {}, "search"));
  let searching = true;
  void search.then(() => { searching = false; });
  assert.deepEqual((await execute(store, definition([{ s: { set: { other: true } } }]), {}, {}, "other")).output, { other: true });
  assert.ok(searching);
  assert.equal(((await search) as { error: { message: string } }).error.message, "task l timed out");
}));

test("an event is known by its source and id", async (context) => {
  const file = await newFile(context);
  const [first, generated] = await during(file, (store) => [store.receive({ ...event("a", { b: 1, a: [0] }, "1"), ext: null }), store.receive({ type: "a" })]);
  assert.deepEqual(Object.keys(first), ["data", "ext", "id", "source", "time", "type"]);
  assert.ok(Math.abs(Date.parse(generated.time) - Date.now()) < 10_000 && generated.id !== "" && generated.source === "urn:open-workflow-agent:api");
  await during(file, async (store) => {
    // A time that the sender did not give is not part of the content.
    assert.deepEqual(store.receive({ ...event("a", { a: [0], b: 1 }, "1"), ext: null }), first);
    assert.deepEqual(store.receive(first), first);
    for (const other of [event("a", { a: [0], b: 1 }, "1"), { ...first, time: "2026-01-01T00:00:00Z" }, { ...first, type: "b" }]) {
      assert.throws(() => store.receive(other), rejection("event identity is already bound to different content"));
    }
    store.receive(event("end", 0));
    assert.deepEqual((await execute(store, definition([{ l: { ...until("a", "end"), output: { as: "${ length }" } } }]))).output, 2);
  });
});

test("what is no event, or decides an approval, is refused", async (context) => during(await newFile(context), async (store) => {
  const nested = (depth: number): Json => depth === 0 ? 1 : { a: nested(depth - 1) };
  store.receive(event("a", nested(62)));
  for (const wrong of [null, [], "a", {}, { type: "" }, { type: 1 }, { type: "a", id: 1 }, { type: "a", data: NaN }, { type: "a", data: 2 ** 60 }, { type: "a", id: "x".repeat(1025) }, event("a", nested(63)), event("a", "x".repeat(1_048_576))]) {
    assert.throws(() => store.receive(wrong as unknown as Received), INVALID, JSON.stringify(wrong)?.slice(0, 80));
  }
  assert.throws(() => store.receive(event("io.openworkflow.agent.approval.decided", { approved: true })), rejection("approval decisions must be submitted through the approval API"));
}));

test("the store keeps a limited number of events, and the host can remove old ones", SOON, async (context) => {
  const file = await newFile(context);
  const kept = () => {
    const db = new DatabaseSync(file);
    const ids = db.prepare("SELECT id FROM events ORDER BY sequence").all().map(({ id }) => id);
    db.close();
    return ids;
  };
  const fill = (count: number, bytes: number) => {
    const db = new DatabaseSync(file);
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count}) INSERT INTO events (owner, source, id, event, bytes, received) SELECT 'anonymous', 'fill', i, '{}', ${bytes}, 0 FROM n`);
    db.close();
  };
  const full = rejection("durable event storage capacity is exhausted");
  await during(file, () => {});
  for (const [count, bytes] of [[9_999, 1], [63, 1_048_576]] as const) {
    fill(count, bytes);
    await during(file, (store) => {
      store.receive(event("a", bytes === 1 ? 1 : "x".repeat(1_000_000), "last"));
      assert.throws(() => store.receive(event("a", bytes === 1 ? 2 : "x".repeat(100_000), "more")), full);
      // A known event needs no room.
      store.receive(event("a", bytes === 1 ? 1 : "x".repeat(1_000_000), "last"));
      store.forgetEvents(new Date(Date.now() - 60_000));
    });
    assert.deepEqual(kept(), ["last"]);
    await during(file, (store) => store.forgetEvents(new Date(Date.now() + 1000)));
    assert.deepEqual(kept(), []);
  }
});

test("an event stays until every listener has read it", SOON, async (context) => {
  const file = await newFile(context);
  const all = new Date(Date.now() + 60_000);
  const column = (query: string) => {
    const db = new DatabaseSync(file);
    const found = db.prepare(query).all().map((row) => Object.values(row)[0]);
    db.close();
    return found;
  };
  const ids = () => column("SELECT id FROM events ORDER BY sequence");
  const listening = definition([{ l: until("part", "end") }]);
  const begin = async (source: string, run: string, options: WorkflowOptions = {}, enough?: Promise<unknown>) => during(file, async (store) => {
    void execute(store, source, options, {}, run).catch(() => {});
    await (enough ?? pause(50));
  });
  /** Continues the run until its listener has read the events up to `cursor`. */
  const readTo = async (cursor: number, source: string, run: string) => {
    while (column("SELECT cursor FROM listeners")[0] !== cursor) await begin(source, run);
  };
  await during(file, (store) => { store.receive(event("part", 1, "1")); store.receive(event("other", 2, "2")); });
  await readTo(2, listening, "r");
  await during(file, (store) => { store.receive(event("part", 3, "3")); store.receive(event("end", 4, "4")); store.forgetEvents(all); });
  // The run has read the first two, also the one that is not for it.
  assert.deepEqual(ids(), ["3", "4"]);
  await during(file, async (store) => assert.deepEqual((await execute(store, listening)).output, [1, 3]));
  await during(file, (store) => store.forgetEvents(all));
  assert.deepEqual(ids(), []);
  // A later event does not get the place of a removed one.
  const [a, b] = [one("part", { data: 5 }), one("part")];
  await during(file, (store) => { store.receive(event("part", 5, "5")); });
  await readTo(5, definition([{ a }, { b }]), "two");
  await during(file, (store) => { store.forgetEvents(all); store.receive(event("part", 6, "6")); });
  await during(file, async (store) => assert.deepEqual((await execute(store, definition([{ a }, { b }]), {}, {}, "two")).output, [6]));
  // Listeners that have enough, or have been given up, keep nothing.
  await during(file, async (store) => {
    store.receive(event("first", 0));
    await outcome(execute(store, definition([{ l: { ...one("none"), timeout: { after: { milliseconds: 5 } } } }]), {}, {}, "failed"));
  });
  let reached = () => {};
  const enough = new Promise<void>((resolve) => { reached = resolve; });
  await begin(definition([
    { enough: one("first") },
    { t: { try: [{ l: { ...one("none"), timeout: { after: { milliseconds: 5 } } } }], catch: { errors: { with: { status: 408 } } } } },
    { f: { fork: { compete: true, branches: [{ l: one("none") }, { w: { wait: { milliseconds: 5 } } }] } } },
    { m: { call: LLM } }, { rest: { wait: { seconds: 20 } } },
  ]), "given up", { model: { complete: async () => { reached(); return null; } } }, enough);
  await during(file, (store) => { store.receive(event("part", 7, "7")); store.forgetEvents(all); });
  assert.deepEqual(ids(), []);
});
