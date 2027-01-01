import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

import { type Json, validateExpressionData } from "./expressions.js";
import type { MessagePart, ToolCallEvent } from "./model-call.js";
import { pointer } from "./reusable.js";

const STREAMS = "langgraph.streams@1.0.0";
export const STREAM_CUSTOM = "langgraph.streams.custom@1.0.0";
const STREAM_MESSAGES = "langgraph.streams.messages@1.0.0";
const STREAM_TASKS = "langgraph.streams.tasks@1.0.0";
const STREAM_TOOLS = "langgraph.streams.tools@1.0.0";
/** The native extensions a workflow may require when the host observes its run. */
export const STREAM_PROFILES = [STREAMS, STREAM_CUSTOM, STREAM_MESSAGES, STREAM_TASKS, STREAM_TOOLS] as const;

/**
 * One native event of a run. Names and values are the ones the Python engine reports. `data` is a
 * copy, so changing it does not change the run.
 */
export type Observation = Readonly<
  | { mode: "values"; scope: string; task_reference: null; data: Json }
  | { mode: "updates"; scope: string; task_reference: string; data: Json }
  | { mode: "tasks"; scope: string; task_reference: string; data: Readonly<{ status: "started" | "completed" | "faulted" }> }
  | { mode: "messages"; scope: string; task_reference: string; data: MessagePart }
  | { mode: "tools"; scope: string; task_reference: string; data: ToolCallEvent }
  | { mode: "custom"; scope: string; task_reference: string; data: Readonly<{ name: string; data: Json }> }
>;
export type Observer = (event: Observation) => void;

/** Where a task is in the workflow, by public reference. */
type Place = Readonly<{ scope: string; reference: string }>;
/** An event the workflow declares for one of its root tasks. Without `literal` it reports the task's result. */
type DeclaredEvent = Readonly<{ task: string; name: string; literal?: Json }>;
/** What a workflow requires of the engine, and the events it declares. */
export type NativeExtensions = Readonly<{ required: ReadonlySet<string>; declared: readonly DeclaredEvent[] }>;

/** What an observed run reports besides the native events of its graphs. */
export type RunObservation = Readonly<{
  /** Every graph adds its nodes here before it runs. Node names are unique within a workflow. */
  nodes: Map<string, Place>;
  /** Reports part of a model's answer. Present only when messages are observed. */
  say?: (place: Place, part: MessagePart) => void;
  /** Reports the start or end of an agent's tool call. Present only when tools are observed. */
  called?: (place: Place, event: ToolCallEvent) => void;
  /** Reports the events declared for a task that has completed or was skipped. */
  completed: (place: Place, data: Json) => void;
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

const TASK = /^\/do\/(?:0|[1-9][0-9]*)$/;
const EVENT_NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const MAX_EVENTS = 64;
const MAX_LITERAL_BYTES = 65_536;
const MAX_LITERALS_BYTES = 262_144;
/** Core reads these too. They belong to extensions that this engine does not have. */
const OTHER_DATA = ["channels", "state.update", "state.replay", "state.branch"].map((name) => `langgraph.${name}@1.0.0`);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function invalid(message: string, reference?: string): never {
  throw new NativeExtensionError("workflow_semantic_error", message, reference === undefined ? {} : { reference });
}

const hasOnly = (value: unknown, ...keys: string[]): value is Record<string, unknown> =>
  isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** Core's checks of `nativeExtensionData`, which holds the events that a workflow declares. */
function admitDeclaredEvents(all: unknown, required: ReadonlySet<string>, tasks: readonly Json[]): readonly DeclaredEvent[] {
  if (!isObject(all)) invalid("document.metadata.owa.nativeExtensionData must be an object");
  if (Object.keys(all).some((key) => key !== STREAM_CUSTOM && !OTHER_DATA.includes(key))) invalid("native extension data is not supported");
  if (!Object.hasOwn(all, STREAM_CUSTOM)) {
    if (required.has(STREAM_CUSTOM)) invalid("required native custom stream needs event bindings");
    return [];
  }
  if (!required.has(STREAM_CUSTOM) || !required.has(STREAMS)) invalid("native custom stream data requires both required stream profiles");
  const payload = all[STREAM_CUSTOM];
  if (!hasOnly(payload, "events")) invalid("native custom stream data must contain only events");
  const { events } = payload;
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_EVENTS) {
    invalid("native custom stream events must contain 1 to 64 root bindings");
  }
  const seen = new Set<string>();
  let total = 0;
  return events.map((event: unknown) => {
    if (!hasOnly(event, "task", "name", "data")) invalid("native custom event must contain only task, name and data");
    const { task, name, data } = event;
    if (typeof task !== "string" || task.length > 64 || !TASK.test(task)) invalid("native custom event task must be a direct root reference");
    const index = Number(task.slice("/do/".length));
    if (index >= tasks.length) invalid("native custom event references an unknown root task");
    if (typeof name !== "string" || !EVENT_NAME.test(name)) invalid("native custom event name is invalid");
    if (seen.has(`${task} ${name}`)) invalid("duplicate native custom event binding");
    seen.add(`${task} ${name}`);
    const fromOutput = hasOnly(data, "from") && data.from === "task_output";
    if (!fromOutput && !hasOnly(data, "literal")) invalid("native custom event data must select literal or task_output");
    const literal = fromOutput ? null : (data as Record<string, unknown>).literal;
    try {
      validateExpressionData(literal);
    } catch {
      invalid("native custom event data is invalid");
    }
    const size = Buffer.byteLength(JSON.stringify(literal), "utf8");
    total += size;
    if (size > MAX_LITERAL_BYTES || total > MAX_LITERALS_BYTES) invalid("native custom event templates exceed their size bounds");
    const reference = `${task}/${pointer(Object.keys(tasks[index] as object)[0])}`;
    return { task: reference, name, ...(fromOutput ? {} : { literal: literal as Json }) };
  });
}

/** Core's checks of `document.metadata.owa` for a workflow with these root tasks. */
export function admitNativeExtensions(owa: unknown, supported: readonly string[], tasks: readonly Json[]): NativeExtensions {
  const required = new Set<string>();
  if (owa === undefined || owa === null) return { required, declared: [] };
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
  const declared = admitDeclaredEvents(owa.nativeExtensionData === undefined ? {} : owa.nativeExtensionData, required, tasks);
  for (const extension of required) {
    if (!supported.includes(extension)) {
      throw new NativeExtensionError(
        "unsupported_workflow_feature", "required native workflow extension is not supported by the selected engine", { extension },
      );
    }
  }
  for (const [extension, label] of [[STREAM_TASKS, "task"], [STREAM_MESSAGES, "message"], [STREAM_TOOLS, "tool"]] as const) {
    if (required.has(extension) && !required.has(STREAMS)) {
      throw new NativeExtensionError("unsupported_workflow_feature", `native ${label} observations require the base native stream profile`);
    }
  }
  return { required, declared };
}

/** What the SDK streams for the graphs of a run, reduced to the parts used here. */
type NativeEvent =
  | readonly ["values", Readonly<{ scope?: string; data: Json }>]
  | readonly ["updates", Readonly<Record<string, Readonly<{ data: Json }>>>]
  | readonly ["tasks", Readonly<{ name: string; result?: object }>]
  | readonly ["custom", Readonly<{ place: Place; part: MessagePart } | { place: Place; tool: ToolCallEvent } | { place: Place; event: Readonly<{ name: string; data: Json }> } | { stopped: string }>];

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
    const at = { scope: payload.place.scope, task_reference: payload.place.reference };
    if ("tool" in payload) return { mode: "tools", ...at, data: payload.tool };
    return "part" in payload ? { mode: "messages", ...at, data: payload.part } : { mode, ...at, data: structuredClone(payload.event) };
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
  { required, declared }: NativeExtensions, report: Observer, start: (observation: RunObservation) => Promise<T>,
): Promise<T> {
  const nodes = new Map<string, Place>();
  const stopped = new Set<string>();
  let outcome: PromiseSettledResult<T> | undefined;
  const outer = new StateGraph(Annotation.Root({ done: Annotation<boolean> }))
    .addNode("workflow", async (_state, { writer }) => {
      [outcome] = await Promise.allSettled([start({
        nodes, stopped: (node) => writer?.({ stopped: node }),
        completed: (place, data) => {
          for (const { task, name, literal = data } of declared) if (task === place.reference) writer?.({ place, event: { name, data: literal } });
        },
        ...(required.has(STREAM_MESSAGES) ? { say: (place, part) => writer?.({ place, part }) } : {}),
        ...(required.has(STREAM_TOOLS) ? { called: (place, tool) => writer?.({ place, tool }) } : {}),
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
