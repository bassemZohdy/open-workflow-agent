import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { AgentMemory } from "../src/agent-memory.js";
import type { AgentTool } from "../src/model-call.js";
import { WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";
import { readFixture, scriptedModel } from "./scripted-host.js";
import { failingAfter, newFile, refused } from "./stored-runs.js";

type Entry = { id: number; text: string; metadata: unknown };
type Request = { name: string; arguments: unknown };
type Fixture = { id: string; requests: Request[][]; results?: unknown[][]; reason?: string; left?: Entry[] };

const NAMES = ["add_memory", "search_memory", "delete_memory"];
const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "memory", version: "1.0.0" }, do: [{ a: { call: "agent:1.0.0@default" } }] });

/** Entries without the time at which they were stored, which must be about now. */
function timeless(results: unknown): unknown {
  return (results as { result: unknown }[]).map(({ result }) => Array.isArray(result) ? result.map(({ created, ...entry }: { created: number }) => {
    assert.ok(Math.abs(Date.now() / 1000 - created) < 60);
    return entry;
  }) : result);
}

/** The results that an agent got for each of its answers. */
async function ask(agentTools: AgentTool[], requests: Request[][]): Promise<unknown[]> {
  const prompts: { tools: unknown; tool_results?: unknown }[] = [];
  const model = scriptedModel({ responses: [...requests.map((tool_calls) => ({ tool_calls })), "done"] }, prompts);
  assert.equal((await executeLiteralWorkflow(source, { input: "q" }, { model, agentTools })).output, "done");
  assert.deepEqual(prompts[0].tools, NAMES);
  return prompts.slice(1).map(({ tool_results }) => timeless(tool_results));
}

const use = (tools: AgentTool[], name: string, request: unknown) => tools.find((tool) => tool.name === `${name}_memory`)!.invoke(request as never, { signal: new AbortController().signal });
const add = async (tools: AgentTool[], text: string, metadata: unknown = {}) => (await use(tools, "add", { text, metadata }) as { id: number }).id;
const texts = async (tools: AgentTool[], query = "") => (await use(tools, "search", { query, limit: 100 }) as Entry[]).map(({ text }) => text);
const isRefused = (reason: string) => (error: { details?: { reason?: string } }) => error.details?.reason === reason;

for (const fixture of await readFixture<Fixture[]>("javascript-agent-memory.json")) {
  test(`agent memory matches shared fixture: ${fixture.id}`, async () => {
    const memory = new AgentMemory();
    const tools = memory.tools("alice");
    if (fixture.results !== undefined) {
      assert.deepEqual(await ask(tools, fixture.requests), fixture.results);
    } else {
      await assert.rejects(ask(tools, fixture.requests), (error) => {
        assert.ok(error instanceof WorkflowExecutionError);
        assert.deepEqual(error.asDict(), {
          code: "workflow_execution_error", message: "bounded memory admission failed", details: { stage: "memory", reason: fixture.reason, instance: "/do/0/a" },
        });
        return true;
      });
      assert.deepEqual(await ask(tools, [[{ name: "search_memory", arguments: {} }]]), [[fixture.left]]);
    }
    memory.close();
  });
}

test("owners do not see each other's entries", async () => {
  const memory = new AgentMemory();
  const [alice, bob] = [memory.tools("alice"), memory.tools("bob")];
  assert.deepEqual([await add(alice, "a"), await add(bob, "b"), await add(alice, "a2")], [1, 1, 2]);
  assert.deepEqual(await use(bob, "delete", { id: 2 }), { deleted: false });
  assert.deepEqual([await texts(alice), await texts(bob), await texts(memory.tools("carol"))], [["a", "a2"], ["b"], []]);
  memory.forget("alice");
  assert.deepEqual([await texts(alice), await texts(bob), await add(alice, "new")], [[], ["b"], 3]);
  for (const owner of ["", "x".repeat(513), "\ud800", undefined]) assert.throws(() => memory.tools(owner as string), RangeError);
  memory.close();
});

test("an owner can have 1000 entries and 16 MiB", { timeout: 60_000 }, async () => {
  const memory = new AgentMemory();
  const [many, large] = [memory.tools("many"), memory.tools("large")];
  for (let n = 1; n <= 1000; n++) assert.equal(await add(many, "x"), n);
  await assert.rejects(add(many, "x"), isRefused("quota_exceeded"));
  await use(many, "delete", { id: 5 });
  assert.equal(await add(many, "x"), 1001);
  // Each has 65,536 bytes with its empty metadata.
  for (let n = 1; n <= 256; n++) assert.equal(await add(large, "é".repeat(32_767)), n);
  await assert.rejects(add(large, ""), isRefused("quota_exceeded"));
  memory.close();
});

test("a file keeps the entries for the next process, and for its owner only", async (context) => {
  const file = await newFile(context);
  const first = new AgentMemory(file);
  await add(first.tools("alice"), "kept", { zero: -0, text: "ü" });
  await use(first.tools("alice"), "delete", { id: await add(first.tools("alice"), "gone") });
  assert.throws(() => new AgentMemory(file), refused("in_use"));
  first.close();
  await assert.rejects(add(first.tools("alice"), "late"), refused("failed"));
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  const second = new AgentMemory(file);
  const [entry] = await use(second.tools("alice"), "search", {}) as (Entry & { metadata: { zero: number } })[];
  assert.deepEqual([entry.text, entry.metadata], ["kept", { zero: -0, text: "ü" }]);
  assert.equal(await add(second.tools("alice"), "next"), 3);
  second.close();
});

test("the files of runs and of memory cannot be confused", async (context) => {
  const [runs, memory, other] = [await newFile(context), await newFile(context), await newFile(context)];
  await new WorkflowStore(runs).close();
  new AgentMemory(memory).close();
  const database = new DatabaseSync(other);
  database.exec("CREATE TABLE t (x)");
  database.close();
  const before = await readFile(other);
  for (const file of [runs, other]) assert.throws(() => new AgentMemory(file), refused("failed"));
  assert.throws(() => new WorkflowStore(memory), refused("failed"));
  assert.deepEqual(await readFile(other), before);
  for (const path of ["", "a\0b", 1]) assert.throws(() => new AgentMemory(path as string), TypeError);
});

test("an entry that could not be stored is an unknown outcome that nothing catches", async (context) => {
  const file = await newFile(context);
  const memory = new AgentMemory(file);
  const caught = JSON.stringify({ ...JSON.parse(source) as object, do: [{ t: { try: [{ a: { call: "agent:1.0.0@default" } }], catch: { do: [{ c: { set: { caught: true } } }] } } }] });
  const model = scriptedModel({ responses: [{ tool_call: { name: "add_memory", arguments: { text: "x" } } }] });
  await assert.rejects(failingAfter(0, () => executeLiteralWorkflow(caught, {}, { model, agentTools: memory.tools("alice") })),
    (error: WorkflowExecutionError) => error.message === "agent tool outcome remains unresolved" && (error.asDict().details as { reason?: string }).reason === "transport_failure");
  memory.close();
  const later = new AgentMemory(file);
  assert.deepEqual(await texts(later.tools("alice")), []);
  assert.equal(await add(later.tools("alice"), "y"), 1);
  later.close();
});

test("a workflow can catch a refused request, and entries outlive a failed run", async () => {
  const memory = new AgentMemory();
  const tasks = [{ t: { try: [{ a: { call: "agent:1.0.0@default" } }], catch: { as: "e", do: [{ c: { set: { reason: "${ $e.reason }" } } }] } } }, { f: { raise: { error: { type: "https://example.test/e", status: 500 } } } }];
  const failing = JSON.stringify({ ...JSON.parse(source) as object, do: tasks });
  const model = scriptedModel({ responses: [{ tool_calls: [{ name: "add_memory", arguments: { text: "x" } }, { name: "delete_memory", arguments: {} }] }] });
  await assert.rejects(executeLiteralWorkflow(failing, {}, { model, agentTools: memory.tools("alice") }), WorkflowExecutionError);
  assert.deepEqual(await texts(memory.tools("alice")), ["x"]);
  memory.close();
});
