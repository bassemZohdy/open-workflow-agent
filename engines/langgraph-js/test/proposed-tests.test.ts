import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { HttpPolicy } from "../src/http-call.js";
import type { Observation } from "../src/native-streams.js";
import { loadWorkflowDefinition, WorkflowDefinitionError } from "../src/workflow-definition.js";
import { executeLiteralWorkflow, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";
import { type HttpCase, withServer } from "./http-server.js";
import { type ModelScript, readFixture, scriptedModel } from "./scripted-host.js";
import { during, newFile } from "./stored-runs.js";

type Received = { type: string; [name: string]: unknown };

/** Runs a case that has events with a store that received them. Published events reach the store too. */
async function withEvents<T>(context: TestContext, received: Received[] | undefined, use: (options: Pick<WorkflowOptions, "events" | "storage">) => Promise<T>): Promise<T> {
  if (received === undefined) return use({});
  return during(await newFile(context), (store) => {
    for (const event of received) store.receive(event as Parameters<typeof store.receive>[0]);
    return use({ storage: { store, run: "case" }, events: { publish: async (event) => { store.receive(event); } } });
  });
}

/** `tests/contract/test_proposed_tests.py` explains the fields and runs the same cases in Python. */
type Case = HttpCase & {
  test: string; id: string; workflow?: object; tasks: unknown[]; input: unknown; model?: ModelScript; prompts?: number;
  history: string[]; completes?: string[]; waits?: [least: number, most: number][]; output?: unknown; error?: unknown;
  requests?: string[]; operations?: number[]; workflows?: object[]; within?: number;
  received?: Received[]; functions?: Record<string, string>; extensions?: string[]; refused?: string; unsupported?: { engines: string[]; error: unknown };
};

const sources = (workflows: object[] = []) => workflows.map((workflow) => JSON.stringify(workflow));
const withoutIds = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "@invocation"));

const MARKS = { started: "+", completed: "-", faulted: "!", interrupted: "?" } as const;
/** Milliseconds that a busy machine may add to a wait. */
const LATE = 3_000;

function source({ id, tasks, workflow, extensions = [] }: Case, observed: boolean): string {
  const nativeExtensions = [...(observed ? ["langgraph.streams", "langgraph.streams.tasks"] : []), ...extensions]
    .map((name) => ({ name, version: "1.0.0", required: true }));
  const document = { dsl: "1.0.3", namespace: "tests", name: id, version: "1.0.0", ...(nativeExtensions.length > 0 ? { metadata: { owa: { nativeExtensions } } } : {}) };
  return JSON.stringify({ document, do: tasks, ...workflow });
}

/** The events of each fork branch, whose order is fixed, by the branch. */
function byBranch(history: string[]): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const event of history) (groups[/^.(.*\/fork\/branches\/\d+)?/.exec(event)![1] ?? ""] ??= []).push(event);
  return groups;
}

function checkWaits(waits: [number, number][], events: { time: number; event: string }[]): void {
  const failed = events.filter(({ event }) => event.startsWith("!"));
  const retried = events.filter(({ event }) => event.startsWith("+")).slice(1);
  assert.equal(retried.length, waits.length);
  for (const [index, [least, most]] of waits.entries()) {
    const wait = retried[index].time - failed[index].time;
    assert.ok(wait >= least * 1000 - 1 && wait <= most * 1000 + LATE, `waited ${wait} ms`);
  }
}

for (const recorded of await readFixture<Case[]>("proposed-tests.json")) {
  test(`proposed test ${recorded.test}: ${recorded.id}`, { timeout: (recorded.within ?? 30) * 1000 }, (context) => withServer(recorded, async (given, http, seen = []) => {
    const run = given.unsupported?.engines.includes("javascript") ? { ...given, history: [], error: given.unsupported.error } : given;
    const outcome = async (observed: boolean) => {
      const prompts: unknown[] = [];
      const events: { time: number; event: string }[] = [];
      seen.length = 0;
      const onObservation = (event: Observation) => {
        if (event.mode === "tasks") events.push({ time: performance.now(), event: `${MARKS[event.data.status]}${event.task_reference}` });
      };
      const options = { http, catalogFunctions: run.functions, workflows: sources(run.workflows), model: scriptedModel(run.model ?? {}, prompts), ...(observed ? { onObservation } : {}) };
      const result = await withEvents(context, run.received, (more) => executeLiteralWorkflow(source(run, observed), run.input as never, { ...options, ...more })).then(({ output }) => ({ output }), (error: unknown) => {
        if (run.refused !== undefined && error instanceof WorkflowDefinitionError) return { refused: "workflow_schema_error" };
        assert.ok(error instanceof WorkflowExecutionError, String(error));
        return run.refused === undefined ? { error: error.asDict() } : { refused: error.code };
      });
      if (run.refused !== undefined) assert.deepEqual(result, { refused: run.refused });
      else assert.deepEqual(withoutIds(result), run.error === undefined ? { output: run.output } : { error: run.error });
      assert.equal(prompts.length, run.prompts ?? 0);
      assert.deepEqual(seen.map(({ method, target }) => `${method} ${target}`), run.requests ?? []);
      if (run.operations !== undefined) {
        const keys = seen.map(({ operation }) => operation);
        assert.deepEqual(keys.map((key) => [...new Set(keys)].indexOf(key)), run.operations);
      }
      return events;
    };

    // A run that is stored, as listening requires, cannot report its history.
    if (run.received !== undefined) return void await outcome(false);
    const events = await outcome(true);
    const history = events.map(({ event }) => event);
    assert.deepEqual(byBranch(history), byBranch(run.history));
    if (run.completes !== undefined) {
      const order = run.completes.map((reference) => `-${reference}`);
      assert.deepEqual(history.filter((event) => order.includes(event)), order);
      const joined = order[0].slice(0, order[0].lastIndexOf("/fork/"));
      assert.ok(history.indexOf(order.at(-1)!) < history.indexOf(joined));
    }
    if (run.waits !== undefined) checkWaits(run.waits, events.filter(({ event }) => event.endsWith("/try/0/call")));
    // Reading the history needs a declaration that ADK does not accept. Without it the outcome is the same.
    if (run.waits === undefined) await outcome(false);
  }));
}

type Change = { value?: unknown };
type Expected = { output?: unknown; error?: unknown; refused?: string };
/** `tests/contract/test_proposed_field_tests.py` explains the rows and runs them in Python. */
type Field = HttpCase & {
  id: string; at: string; received?: Received[]; workflow: Record<string, unknown>; workflows?: object[]; input: unknown; model?: ModelScript;
  functions?: Record<string, string>; schemas?: Record<string, string>; expected: Expected; other: Change & { expected: Expected }; invalid: Change[];
};

function changed({ workflow, at }: Field, change: Change): Record<string, unknown> {
  const copy = structuredClone(workflow);
  const path = at.split("/").slice(1);
  const last = path.pop()!;
  const node = path.reduce((value, part) => value[part] as Record<string, unknown>, copy);
  if ("value" in change) node[last] = change.value;
  else delete node[last];
  return copy;
}

const fieldSource = ({ id }: Field, workflow: object) =>
  JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: id.toLowerCase(), version: "1.0.0" }, ...workflow });

async function checkField(context: TestContext, field: Field, workflow: object, expected: Expected, http?: HttpPolicy): Promise<void> {
  let definition: object;
  try {
    definition = await loadWorkflowDefinition(fieldSource(field, workflow));
  } catch (error) {
    assert.ok(error instanceof WorkflowDefinitionError, String(error));
    assert.deepEqual({ refused: "workflow_schema_error" }, expected);
    return;
  }
  assert.deepEqual(definition, JSON.parse(fieldSource(field, workflow)));
  const actual = await withEvents(context, field.received, (more) =>
    executeLiteralWorkflow(fieldSource(field, workflow), field.input as never, { http, catalogFunctions: field.functions, schemas: field.schemas, workflows: sources(field.workflows), model: scriptedModel(field.model ?? {}), ...more }))
    .then(({ output }): Expected => ({ output }), (error: unknown): Expected => {
      assert.ok(error instanceof WorkflowExecutionError, String(error));
      return expected.refused === undefined ? { error: error.asDict() } : { refused: error.code };
    });
  assert.deepEqual(actual, expected);
}

for (const recorded of await readFixture<Field[]>("proposed-field-tests.json")) {
  test(`proposed test ${recorded.id}: ${recorded.at}`, { timeout: 30_000 }, (context) => withServer(recorded, async (field, http) => {
    await checkField(context, field, field.workflow, field.expected, http);
    await checkField(context, field, changed(field, field.other), field.other.expected, http);
    for (const change of field.invalid) {
      await assert.rejects(loadWorkflowDefinition(fieldSource(field, changed(field, change))),
        (error) => error instanceof WorkflowDefinitionError && error.message.startsWith("schema validation failed"));
    }
  }));
}
