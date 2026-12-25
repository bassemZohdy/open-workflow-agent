import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

import type { Json } from "./expressions.js";
import type { MessagePart } from "./model-call.js";

const STREAMS = "langgraph.streams@1.0.0";
const STREAM_MESSAGES = "langgraph.streams.messages@1.0.0";
const STREAM_TASKS = "langgraph.streams.tasks@1.0.0";
/** The native extensions a workflow may require when the host observes its run. */
export const STREAM_PROFILES = [STREAMS, STREAM_MESSAGES, STREAM_TASKS] as const;

/**
 * One native event of a run. Names and values are the ones the Python engine reports. `data` is a
 * copy, so changing it does not change the run.
 */
export type Observation = Readonly<
  | { mode: "values"; scope: string; task_reference: null; data: Json }
  | { mode: "updates"; scope: string; task_reference: string; data: Json }
  | { mode: "tasks"; scope: string; task_reference: string; data: Readonly<{ status: "started" | "completed" | "faulted" }> }
  | { mode: "messages"; scope: string; task_reference: string; data: MessagePart }
>;
export type Observer = (event: Observation) => void;

/** Where a task is in the workflow, by public reference. */
type Place = Readonly<{ scope: string; reference: string }>;
/** What an observed run reports besides the native events of its graphs. */
export type RunObservation = Readonly<{
  /** Every graph adds its nodes here before it runs. Node names are unique within a workflow. */
  nodes: Map<string, Place>;
  /** Reports part of a model's answer. Present only when messages are observed. */
  say?: (place: Place, part: MessagePart) => void;
  /** Tells that a node is about to fail only because the run needs it no more. */
  stopped: (node: string) => void;
}>;

/** A declaration core refuses too. `details` are the ones core reports. */
export class NativeExtensionError extends Error {
  constructor(
    readonly code: "workflow_semantic_error" | "unsupported_workflow_feature", message: string,
    readonly details: Readonly<{ reference?: string; extension?: string }> = {},
  ) {
    super(message);
    this.name = "NativeExtensionError";
  }
}

const MAX_DECLARATIONS = 32;
const MAX_NAME_LENGTH = 128;
const MAX_VERSION_LENGTH = 64;
const NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function invalid(message: string, reference?: string): never {
  throw new NativeExtensionError("workflow_semantic_error", message, reference === undefined ? {} : { reference });
}

/** Core's checks of `document.metadata.owa.nativeExtensions`. Returns the extensions the workflow requires. */
export function admitNativeExtensions(owa: unknown, supported: readonly string[]): ReadonlySet<string> {
  const required = new Set<string>();
  if (owa === undefined || owa === null) return required;
  if (!isObject(owa)) invalid("document.metadata.owa must be an object");
  const declarations = owa.nativeExtensions === undefined ? [] : owa.nativeExtensions;
  if (!Array.isArray(declarations)) invalid("document.metadata.owa.nativeExtensions must be an array");
  if (declarations.length > MAX_DECLARATIONS) invalid("native extension declarations exceed the limit of 32");
  const seen = new Set<string>();
  for (const [index, declaration] of declarations.entries()) {
    const at = `/document/metadata/owa/nativeExtensions/${index}`;
    if (!isObject(declaration) || Object.keys(declaration).some((key) => !["name", "version", "required"].includes(key))) {
      invalid("native extension declaration must contain only name, version and required", at);
    }
    const { name, version } = declaration;
    const needed = declaration.required === undefined ? true : declaration.required;
    if (typeof name !== "string" || name.length > MAX_NAME_LENGTH || !NAME.test(name)) {
      invalid("native extension name must be a namespaced identifier", `${at}/name`);
    }
    if (typeof version !== "string" || version.length > MAX_VERSION_LENGTH || !VERSION.test(version)) {
      invalid("native extension version must be an exact semantic version", `${at}/version`);
    }
    if (typeof needed !== "boolean") invalid("native extension required must be a boolean", `${at}/required`);
    const extension = `${name}@${version}`;
    if (seen.has(extension)) invalid("duplicate native extension declaration", at);
    seen.add(extension);
    if (needed) required.add(extension);
  }
  for (const extension of required) {
    if (!supported.includes(extension)) {
      throw new NativeExtensionError(
        "unsupported_workflow_feature", "required native workflow extension is not supported by the selected engine", { extension },
      );
    }
  }
  for (const [extension, label] of [[STREAM_TASKS, "task"], [STREAM_MESSAGES, "message"]] as const) {
    if (required.has(extension) && !required.has(STREAMS)) {
      throw new NativeExtensionError("unsupported_workflow_feature", `native ${label} observations require the base native stream profile`);
    }
  }
  return required;
}

/** What the SDK streams for the graphs of a run, reduced to the parts used here. */
type NativeEvent =
  | readonly ["values", Readonly<{ scope?: string; data: Json }>]
  | readonly ["updates", Readonly<Record<string, Readonly<{ data: Json }>>>]
  | readonly ["tasks", Readonly<{ name: string; result?: object }>]
  | readonly ["custom", Readonly<{ place: Place; part: MessagePart } | { stopped: string }>];

/** Keeps a task's data and public place. Context, routing and node names stay private. */
function project([mode, payload]: NativeEvent, nodes: ReadonlyMap<string, Place>, stopped: Set<string>): Observation | undefined {
  if (mode === "values") {
    return payload.scope === undefined ? undefined : { mode, scope: payload.scope, task_reference: null, data: structuredClone(payload.data) };
  }
  if (mode === "custom") {
    if ("stopped" in payload) {
      stopped.add(payload.stopped);
      return undefined;
    }
    return { mode: "messages", scope: payload.place.scope, task_reference: payload.place.reference, data: payload.part };
  }
  const [name, update] = mode === "tasks" ? [payload.name, undefined] : Object.entries(payload)[0];
  const place = nodes.get(name);
  if (place === undefined) return undefined; // The outer node.
  const at = { scope: place.scope, task_reference: place.reference };
  if (mode === "updates") return { mode, ...at, data: structuredClone(update!.data) };
  // A node that failed has a result without any data. No two runs of one node overlap.
  const status = payload.result === undefined ? "started" : Object.hasOwn(payload.result, "data") ? "completed" : "faulted";
  if (status === "faulted" && stopped.delete(name)) return undefined;
  return { mode, ...at, data: { status } };
}

/**
 * Runs a workflow and reports its native events in order, all of them before this settles. The
 * workflow's graphs run inside one outer node that never fails, because the SDK drops the queued
 * events of a graph that does. A failing `report` ends the reports and never affects the run.
 */
export async function observeRun<T>(
  required: ReadonlySet<string>, report: Observer, start: (observation: RunObservation) => Promise<T>,
): Promise<T> {
  const nodes = new Map<string, Place>();
  const stopped = new Set<string>();
  let outcome: PromiseSettledResult<T> | undefined;
  const outer = new StateGraph(Annotation.Root({ done: Annotation<boolean> }))
    .addNode("workflow", async (_state, { writer }) => {
      [outcome] = await Promise.allSettled([start({
        nodes, stopped: (node) => writer?.({ stopped: node }),
        ...(required.has(STREAM_MESSAGES) ? { say: (place, part) => writer?.({ place, part }) } : {}),
      })]);
      return { done: true };
    })
    .addEdge(START, "workflow").addEdge("workflow", END).compile();
  let active = true;
  const end = () => { active = false; };
  const events = await outer.stream({ done: false }, {
    streamMode: ["values", "updates", "custom", ...(required.has(STREAM_TASKS) ? ["tasks" as const] : [])], subgraphs: true,
  });
  for await (const [, mode, payload] of events) {
    const event = active ? project([mode, payload] as NativeEvent, nodes, stopped) : undefined;
    if (event === undefined) continue;
    try {
      Promise.resolve(report(event)).catch(end);
    } catch {
      end();
    }
  }
  if (outcome?.status !== "fulfilled") throw outcome?.reason;
  return outcome.value;
}
