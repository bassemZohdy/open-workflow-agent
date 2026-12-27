import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { WorkflowEvent } from "../src/event-publication.js";
import { WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, runSchedule } from "../src/workflow-execution.js";
import { definition, during, execute, newFile, refused } from "./stored-runs.js";

const SOON = { timeout: 30_000 };
const listen = (type: string) => ({ l: { listen: { to: { one: { with: { type } } } } } });
const event = (type: string, data: number, id = `${data}`) => ({ type, source: "urn:s", id, data });
const start = (name: string, more: object = {}) => ({ c: { run: { ...more, workflow: { namespace: "tests", name, version: "1.0.0" } } } });
const stopped = (work: Promise<unknown>) => assert.rejects(work, refused("stopped"));

test("a stored run is only given to its owner", SOON, async (context) => {
  await during(await newFile(context), async (store) => {
    const source = definition([{ s: { set: { x: 1 } } }]);
    const run = (run: string, owner?: string) => executeLiteralWorkflow(source, {}, { owner, storage: { store, run } });
    await run("a", "ann");
    assert.deepEqual((await run("a", "ann")).output, { x: 1 });
    // A caller without a name is another one, so a missing name gives nothing away.
    for (const other of ["bob", undefined, "anonymous"]) await assert.rejects(run("a", other), refused("conflict"));
    await run("nobody");
    assert.deepEqual((await run("nobody", "anonymous")).output, { x: 1 });
    await assert.rejects(run("nobody", "ann"), refused("conflict"));
    for (const owner of ["", "\ud800", 7, null]) await assert.rejects(run("b", owner as string), TypeError);
    await assert.rejects(run("b", "x".repeat(1025)), RangeError);
    await run("b", "x".repeat(1024));
    for (const owner of ["", 7, null]) assert.throws(() => store.receive(event("x", 1), { owner: owner as string }), TypeError);
  });
});

test("children and what they publish belong to the owner of the run", SOON, async (context) => {
  const file = await newFile(context);
  const workflows = [definition([listen("x"), { e: { emit: { event: { with: { source: "urn:c", type: "got", data: "${ .[0] }" } } } } }], {}, "child")];
  const got: [WorkflowEvent, string][] = [];
  const events = { publish: async (published: WorkflowEvent, { owner }: { owner: string }) => { got.push([published, owner]); } };
  const options = { workflows, events, owner: "ann" };
  await during(file, async (store) => {
    const waited = execute(store, definition([start("child")]), options, {}, "waits");
    await execute(store, definition([start("child", { await: false })]), options, {}, "leaves");
    await pause(100);
    store.receive(event("x", 1), { owner: "bob" });
    store.receive(event("x", 2));
    await pause(200);
    assert.deepEqual(got, []);
    // Both continue in another process.
    await Promise.all([store.close(), stopped(waited)]);
  });
  await during(file, async (store) => {
    const left = store.unfinished();
    assert.deepEqual(left.map(({ owner, parent }) => `${owner} ${parent}`).sort(), ["ann leaves", "ann undefined"]);
    await assert.rejects(execute(store, left[0].workflow, { workflows, events }, left[0].input, left[0].run), refused("conflict"));
    store.receive(event("x", 3), { owner: "ann" });
    await Promise.all(left.map(({ run, workflow, input, owner }) => execute(store, workflow, { workflows, events, owner }, input, run)));
  });
  assert.deepEqual(got.map(([{ data }, owner]) => [data, owner]), [[3, "ann"], [3, "ann"]]);
  await executeLiteralWorkflow(definition([{ e: { emit: { event: { with: { source: "urn:c", type: "plain" } } } } }]), {}, { events });
  assert.equal(got.at(-1)![1], "anonymous");
});

test("a schedule and its runs belong to one owner", SOON, async (context) => {
  const file = await newFile(context);
  const source = definition([{ s: { set: { got: "${ .[0] }" } } }, listen("more")], { schedule: { on: { one: { with: { type: "x" } } } } });
  const outputs: unknown[] = [];
  const begin = (store: WorkflowStore, owner?: string) => runSchedule(source, {}, {
    owner, storage: { store, schedule: "s" }, onRun: (_, result) => { outputs.push("output" in result ? result.output : result); },
  });
  await during(file, async (store) => {
    const running = begin(store, "ann");
    await pause(100);
    assert.deepEqual(store.schedules().map(({ owner }) => owner), ["ann"]);
    store.receive(event("x", 1), { owner: "bob" });
    store.receive(event("x", 2));
    store.receive(event("x", 3), { owner: "ann" });
    await pause(200);
    await Promise.all([store.close(), stopped(running)]);
  });
  await during(file, async (store) => {
    for (const other of ["bob", undefined]) await assert.rejects(begin(store, other), refused("conflict"));
    const running = begin(store, "ann");
    store.receive(event("more", 4), { owner: "bob" });
    store.receive(event("more", 5), { owner: "ann" });
    while (outputs.length === 0) await pause(10);
    store.receive(event("x", 6), { owner: "bob" });
    await pause(200);
    store.cancelSchedule("s");
    await running;
  });
  assert.deepEqual(outputs, [[5]]);
});

test("a listener does not work on the events of others", SOON, async (context) => {
  const file = await newFile(context);
  const all = new Date(Date.now() + 60_000);
  await during(file, async (store) => {
    const waiting = execute(store, definition([listen("x")]), { owner: "ann" });
    await pause(100);
    for (let id = 0; id < 300; id++) store.receive(event("x", id), { owner: "bob" });
    // A listener that saw them as new ones would never let the process rest.
    const begin = process.cpuUsage();
    await pause(500);
    const { user, system } = process.cpuUsage(begin);
    assert.ok(user + system < 250_000, `${user + system} µs of work`);
    // Nor does it keep them.
    store.forgetEvents(all);
    store.receive(event("x", -1, "0"), { owner: "bob" });
    store.receive(event("x", 7), { owner: "ann" });
    assert.deepEqual((await waiting).output, [7]);
  });
});
