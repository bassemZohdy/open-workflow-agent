import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import type { TestContext } from "node:test";

import type { Json } from "../src/expressions.js";
import { ModelCallError } from "../src/model-call.js";
import { RunStoreError, WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";

export const LLM = "llm:1.0.0@default";

export const definition = (tasks: unknown[], fields: object = {}, name = "stored") =>
  JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name, version: "1.0.0" }, do: tasks, ...fields });

export async function newFile(context: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "owa-run-store-"));
  context.after(() => rm(folder, { recursive: true }));
  return join(folder, "runs.sqlite");
}

/** Opens the file for one action, like a process that starts again. */
export async function during<T>(file: string, action: (store: WorkflowStore) => Promise<T> | T): Promise<T> {
  const store = new WorkflowStore(file);
  try {
    return await action(store);
  } finally {
    await store.close();
  }
}

export const execute = (store: WorkflowStore, source: string, options: WorkflowOptions = {}, input: unknown = {}, run = "r") =>
  executeLiteralWorkflow(source, input, { ...options, storage: { store, run } });

export const refused = (reason: RunStoreError["reason"]) => (error: unknown) => error instanceof RunStoreError && error.reason === reason;

/** What a run gives its caller. The random IDs of child workflows are not part of it. */
export async function outcome(work: Promise<{ output: Json }>): Promise<unknown> {
  const result = await work.then(({ output }) => ({ output }), (error: unknown) => {
    if (!(error instanceof WorkflowExecutionError)) throw error;
    return { error: error.asDict() };
  });
  return JSON.parse(JSON.stringify(result).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "ID"));
}

/**
 * A model that notes its calls and answers with the prompt. A "flaky" prompt fails the first time, and a
 * "held" one until its call is stopped.
 */
export function countingModel() {
  const calls: Json[] = [];
  return {
    calls,
    model: { complete: async (prompt: Json, { signal }: { signal: AbortSignal }) => {
      const repeated = calls.some((call) => JSON.stringify(call) === JSON.stringify(prompt));
      calls.push(structuredClone(prompt));
      if (JSON.stringify(prompt).includes("held")) {
        await new Promise((stopped) => { signal.addEventListener("abort", stopped); });
        throw new ModelCallError("stopped");
      }
      if (JSON.stringify(prompt).includes("flaky") && !repeated) throw new ModelCallError("controlled failure");
      return { said: prompt };
    } },
  };
}

/** Starts a run whose first task is a call, and closes the store a little after that call has ended. */
export async function interrupt(file: string, source: string, options: WorkflowOptions = {}, input: unknown = {}): Promise<void> {
  const store = new WorkflowStore(file);
  let run: Promise<unknown> | undefined;
  await new Promise<void>((called, fail) => {
    const model = { complete: async () => {
      setTimeout(called, 50);
      return "started";
    } };
    run = execute(store, source, { ...options, model }, input);
    run.catch(fail);
  });
  const [stopped] = await Promise.all([run!.catch((error: unknown) => error), store.close()]);
  if (!refused("stopped")(stopped)) throw stopped;
}

/** A first task for `interrupt` that does not change the data. */
export const BEGIN = { begin: { call: LLM, output: { as: "${ $input }" } } };

/** Runs `work` in which only the first `writes` changes of the file succeed. */
export async function failingAfter<T>(writes: number, work: () => Promise<T>): Promise<T> {
  const { run } = StatementSync.prototype;
  StatementSync.prototype.run = function (...values) {
    if (writes-- <= 0) throw new Error("controlled crash");
    return Reflect.apply(run, this, values) as ReturnType<StatementSync["run"]>;
  };
  try {
    return await work();
  } finally {
    StatementSync.prototype.run = run;
  }
}

/** The runs of a closed file and whether each has an output, an error or no end. */
export function endings(file: string): [run: string, ending: string][] {
  const database = new DatabaseSync(file);
  try {
    return database.prepare("SELECT run, outcome FROM runs ORDER BY rowid").all()
      .map(({ run, outcome }) => [run as string, outcome === null ? "none" : Object.keys(JSON.parse(outcome as string) as object)[0]]);
  } finally {
    database.close();
  }
}
