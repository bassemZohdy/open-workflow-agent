import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { setImmediate } from "node:timers/promises";

import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { Annotation, END, getConfig, START, StateGraph } from "@langchain/langgraph";

import { admitDataSchema, byCodePoint, DataSchemaError, firstViolation, SchemaDocuments } from "./data-schema.js";
import {
  admitExpressions, evaluateExpression, ExpressionCrash, ExpressionFailure, hasExpression, INVALID_DATA, isDynamic, loadExpressions,
  type Jq, type Json, type Variables,
} from "./expressions.js";
import { admitHttp, callHttp, HttpCallError, type HttpHost, type HttpPolicy } from "./http-call.js";
import { admitsTemplate, fillAddresses } from "./endpoint-template.js";
import { callOpenApi } from "./openapi-call.js";
import { callMcp, MCP_VERSION } from "./mcp-call.js";
import { callA2a } from "./a2a-call.js";
import { sortKeys } from "./json-text.js";
import { type Cron, nextTime, readCron, zoneClock } from "./cron.js";
import { considerEvent, type EventExpressions, eventStrategy, type Found, type ListenerProgress, needsNoEvent, NOTHING_FOUND, readEvent, type ReadMode } from "./event-listener.js";
import { admitEvents, type EventHost, type EventOptions, EventRejectedError, publishEvent } from "./event-publication.js";
import {
  admitHost, assertRunning, completeModel, MAX_AGENT_ROUNDS, ModelCallError, OutcomeUnknown, PromptProfileError, runAgent,
  RunStopped, ToolCallError, ToolRefusedError, type HostOptions, type ModelHost,
} from "./model-call.js";
import {
  admitNativeExtensions, NativeExtensionError, observeRun, STREAM_CUSTOM, STREAM_PROFILES, type NativeExtensions, type Observer, type RunObservation,
} from "./native-streams.js";
import { type Extension, Reusable, ReusableError, REUSABLE_SECTIONS } from "./reusable.js";
import { compileRetry, DurationError, MAX_TIMER_MS, retryDelay, RetryPolicyError, seconds, sleep, type RetryPolicy, waitSeconds } from "./retry.js";
import { assertText, CANCELLED, type Journal, NO_OWNER, RunStoreError, type StoredSchedule, type WorkflowStore } from "./run-store.js";
import {
  type Detail, lifecycleEvent, type LifecycleEvent, type LifecycleEventType, type Occurrence, specificationError, specificationEvent,
  type SpecificationEvent, type SpecificationEventKind,
} from "./lifecycle-events.js";
import { admitFunctions, CatalogError, FunctionCatalogs, type FunctionDocuments, hasCredentials, hasOnlySecureAddresses, type ImportedFunction } from "./function-catalog.js";
import { type Address, WorkflowCatalog } from "./workflow-catalog.js";
import { loadWorkflowDefinition, parseWorkflowDocument, sourceValue, WorkflowDefinitionError, workflowSource } from "./workflow-definition.js";

type SwitchCase = Readonly<{ name: string; when?: Json; next: string; endsWorkflow: boolean }>;
/**
 * Variables a scope sees besides its data. In a function, `call` is the reference of the call and
 * `body` that of the function.
 */
/** `hook` is set within an extension, whose tasks are not extended themselves, nor are functions they call. */
/** `source` is set inside a catalog function: what goes wrong there is reported at the task that calls it. */
type Scope = Readonly<{ bindings: readonly string[]; call?: string; body?: string; hook?: true; source?: string }>;
/** Task-level data flow. `$context` changes only through `exported`. */
type DataFlow = Readonly<{
  condition?: Json; from?: Json; as?: Json; exported?: Json;
  inputSchema?: Json; outputSchema?: Json; exportSchema?: Json;
}>;
/** Data and context of the last task that completed directly in a scope. */
type Progress = { data: Json; context: Json };
type Task = Readonly<{
  /** Public reference of the scope this task runs in. */
  scope: string;
  reference: string;
  /** Node name, unique within the workflow. */
  key: string;
  name: string;
  /** The task as the workflow declares it, for `$task.definition`. */
  definition: Json;
  next: string;
  endsWorkflow: boolean;
  flow: DataFlow;
  /** Seconds for everything from `if` to the result, but not for `output.as`, `export` and `hooks.after`. */
  timeout?: number;
  /** What an extension does around this task. */
  hooks?: Readonly<{ when?: Json; before?: readonly Task[]; after?: readonly Task[] }>;
  value?: Json;
  dynamic?: boolean;
  cases?: readonly SwitchCase[];
  loop?: Readonly<{ each: string; at: string; source: Json; guard?: Json; children: readonly Task[] }>;
  fallback?: SwitchCase;
  problem?: Readonly<Record<string, Json>>;
  /** A call that the host has made possible. */
  completion?: "llm" | "agent" | "http" | "openapi" | "mcp" | "a2a";
  /** The workflow that `run` starts, with `payload` as its input. */
  child?: Address;
  /** The child goes on as a run of its own. The output of the task is its input. */
  detached?: true;
  /** `event.with` of an `emit` task. */
  event?: Json;
  /** The duration of a `wait` task. */
  wait?: Json;
  /** Which events a `listen` task takes, and what it does with each one. */
  listener?: Readonly<{ to: Json; read: ReadMode; item: string; at: string; children: readonly Task[]; flow: DataFlow }>;
  /** The call is that of a catalog function. */
  imported?: true;
  /** `with` of a call. Without it the call gets the task input. */
  payload?: Json;
  children?: readonly Task[];
  attempt?: readonly Task[];
  branches?: readonly (readonly Task[])[];
  /** The first branch with an outcome decides the fork. */
  compete?: boolean;
  handler?: Readonly<{
    filter: Readonly<Record<string, Json>>;
    as: string;
    when?: Json;
    exceptWhen?: Json;
    retry?: RetryPolicy & Readonly<{ when?: Json; exceptWhen?: Json }>;
    children: readonly Task[];
    next?: string;
    endsWorkflow?: boolean;
  }>;
}>;

const MAX_TASKS = 256;
const MAX_STEPS = 512;
const MAX_SCOPE_DEPTH = 8;
const MAX_VALUE_BYTES = 1_048_576;
const MAX_WORKFLOWS = 256;
/** Core's limits for the schema documents of one workflow. Here they count all that the host passes. */
const MAX_SCHEMAS = 32;
const MAX_SCHEMAS_BYTES = 16_000_000;
/** Core's default limits for the workflows below the first one. */
const MAX_CHILD_DEPTH = 32;
const MAX_CHILDREN = 1000;
/** Core stores what a child returns and what an event holds inside a record, which has at most 64 levels. */
const MAX_RECORD_DEPTH = 63;
/** Where a task leads that leaves its scope with `exit`. The last task of a scope leads to `END`. */
const EXIT = "@exit";
const State = Annotation.Root({
  scope: Annotation<string>,
  data: Annotation<Json>,
  context: Annotation<Json>,
  next: Annotation<string>,
  ended: Annotation<boolean>,
  /** How often each task has started in this scope. */
  visits: Annotation<Readonly<Record<string, number>>>,
});

export class WorkflowExecutionError extends Error {
  constructor(
    readonly code: "unsupported_workflow_feature" | "workflow_schema_error" | "workflow_semantic_error" | "workflow_execution_error" | "expression_error" | "model_error" | "tool_error" | "event_validation_error" | "invocation_cancelled",
    message: string,
    readonly reference: string,
    readonly problem?: Readonly<Record<string, Json>>,
    /** What `catch` sees besides code and message, for errors that are catchable but not OWS `raise` problems. */
    readonly catchView?: Readonly<{ status: number; type: string }>,
    /** Extra projected details for admission errors that carry more than a reference. */
    private readonly admission?: Readonly<Record<string, Json>>,
  ) {
    super(message);
    this.name = "WorkflowExecutionError";
    if (Buffer.byteLength(reference, "utf8") > 8192) this.reference = "/";
  }

  asDict() {
    return {
      code: this.code, message: this.message,
      details: this.problem === undefined ? { ...(this.reference === "" ? {} : { reference: this.reference }), ...structuredClone(this.admission ?? {}) }
        : { ...structuredClone(this.problem), ...(this.reference === "" ? {} : { instance: this.reference }) },
    };
  }
}

/** `catch` never handles this: an action may have happened without a known result, or jq no longer works. */
class UncatchableError extends WorkflowExecutionError {}

/**
 * A time limit that is running. `check` stops the tasks if their time is over but the timer had no turn
 * yet. `unresolved` is the task whose call was still running when the time was over.
 */
type Deadline = { readonly signal: AbortSignal; readonly check: () => void; unresolved?: string };

/**
 * What the scopes of one workflow run share. The branches of a fork, and a retry with a time limit,
 * also have a `signal` that stops only them. Once a task has ended the workflow, `ended` is set and
 * no other task runs, not even the handler of a later error. `end` tells the enclosing forks.
 * `path` names this point of this run: a retry has the same one, every other repetition another.
 * `place` is where a stored run keeps its records about this point: every attempt has another one.
 */
type Run = Readonly<{
  /** What `$task` is within an extension: the extended task, and the fields of its definition. */
  extended?: Json;
  jq: Jq; path: string; place: string; journal?: Journal; count: { steps: number; ended: boolean }; end?: () => void; host?: ModelHost; http?: HttpHost; events?: EventHost; signal?: AbortSignal; deadlines?: readonly Deadline[]; observation?: RunObservation;
  /** The workflows that `run` can start, how far below the first one this one is, and how many were started in all. */
  catalog: WorkflowCatalog<AdmittedWorkflow>; depth: number; children: { started: number };
  /** Starts a run that is stored under the name `run`, and does not wait for it. Only a stored run has this. */
  detach?: (run: string, text: string, workflow: AdmittedWorkflow, input: Json) => void;
  identity: Identity;
  /** Reports the identity of a workflow that this one starts, and gives what reports its events. */
  announce: Announce; notify: Notify; specify: Specify;
}>;

/**
 * A node of the host's own graph may call this component. Without this, the SDK would make the run a
 * subgraph of that graph, which then stores and streams the run's private state.
 */
function outsideCallingGraph<T>(run: () => Promise<T>): Promise<T> {
  return AsyncLocalStorageProviderSingleton.runWithConfig(undefined, run, true);
}

function reject(reference: string): never {
  throw new WorkflowExecutionError(
    "unsupported_workflow_feature", "feature is outside the JavaScript literal execution profile", reference,
  );
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Core refuses these values anywhere in a workflow and its input, even where no task uses them. */
function refuseData(): never {
  throw new WorkflowExecutionError("expression_error", INVALID_DATA, "", { reason: "invalid_json" });
}

function jsonValue(value: unknown, reference: string, depth = 0, literal = false): asserts value is Json {
  if (depth > 64) refuseData();
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") {
    if (literal && value.includes("${")) reject(reference);
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) refuseData();
    return;
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) reject(reference);
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value") || !descriptor.enumerable) reject(reference);
      jsonValue(descriptor.value, reference, depth + 1, literal);
    }
    return;
  }
  if (!object(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) reject(reference);
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) reject(reference);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!Object.hasOwn(descriptor, "value") || !descriptor.enumerable) reject(reference);
    jsonValue(descriptor.value, reference, depth + 1, literal);
  }
}

function bounded(value: unknown, reference: string, literal = false): Json {
  jsonValue(value, reference, 0, literal);
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_VALUE_BYTES) reject(reference);
  return structuredClone(value);
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function pointer(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

const FILTER_KEYS = ["type", "status", "instance", "title", "detail"] as const;

function compileFilter(catchBody: Record<string, unknown>, reference: string): Readonly<Record<string, Json>> {
  if (catchBody.errors === undefined) return {};
  const errors = catchBody.errors;
  if (!object(errors) || Object.keys(errors).length !== 1 || !object(errors.with)) reject(`${reference}/errors`);
  const filter = errors.with;
  const keys = Object.keys(filter);
  if (keys.length === 0 || keys.some((key) => !(FILTER_KEYS as readonly string[]).includes(key))) reject(`${reference}/errors/with`);
  for (const key of keys) {
    const value = filter[key];
    const valid = key === "status" ? typeof value === "number" && Number.isSafeInteger(value) : typeof value === "string";
    if (!valid) reject(`${reference}/errors/with/${key}`);
  }
  return bounded(filter, `${reference}/errors/with`, true) as Record<string, Json>;
}

/** The error as `catch` sees it: what the run would report, with missing standard fields filled in as in core. */
function caughtError(error: WorkflowExecutionError): Record<string, Json> {
  const { code, message, details } = error.asDict();
  const caught: Record<string, Json> = { code, message, ...details };
  for (const [key, value] of Object.entries({ ...error.catchView, title: code, detail: message })) caught[key] ??= value;
  return caught;
}

function admitSlotExpressions(jq: Jq, value: Json, reference: string, names: readonly string[]): void {
  try {
    admitExpressions(jq, value, names);
  } catch (error) {
    if (!(error instanceof ExpressionFailure)) throw error;
    if (error.reason === "unsupported_profile") reject(reference);
    throw new WorkflowExecutionError("expression_error", error.message, reference);
  }
}

const TIMEOUT_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/timeout";
const COMMUNICATION_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/communication";
const VALIDATION_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/validation";
const RUNTIME_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/runtime";
const CONFIGURATION_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/configuration";
const EXPRESSION_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/expression";

function evaluateSlot(jq: Jq, task: Pick<Task, "reference">, data: Json, value: Json, variables: Variables, limit = MAX_VALUE_BYTES): Json {
  try {
    const result = evaluateExpression(jq, value, data, variables);
    if (Buffer.byteLength(JSON.stringify(result), "utf8") > limit) {
      throw new WorkflowExecutionError("workflow_execution_error", "expression result exceeds the value limit", task.reference);
    }
    return result;
  } catch (error) {
    if (error instanceof ExpressionCrash) throw new UncatchableError("expression_error", error.message, task.reference, { reason: "evaluator_crashed" });
    throw expressionError(task, error);
  }
}

function expressionError(task: Pick<Task, "reference">, error: unknown): unknown {
  if (!(error instanceof ExpressionFailure)) return error;
  return new WorkflowExecutionError(
    "expression_error", error.message, task.reference,
    error.reason === undefined ? {} : { reason: error.reason },
    { status: 400, type: EXPRESSION_ERROR_TYPE },
  );
}

/** Fills in the `{name}` templates of a call's addresses from the task input. */
function callAddresses(task: Task, payload: Json, data: Json): Json {
  try {
    return fillAddresses(task.completion!, payload, task.payload, data);
  } catch (error) {
    throw expressionError(task, error);
  }
}

const MODEL_CALL = "llm:1.0.0@default";
const AGENT_CALL = "agent:1.0.0@default";
const HTTP_CALL = "http";
const OPENAPI_CALL = "openapi";
const MCP_CALL = "mcp";
const A2A_CALL = "a2a";

/** What a call passes on: its `with`, or else the task input. */
function callInput(jq: Jq, task: Task, data: Json, variables: Variables): Json {
  const { payload } = task;
  return payload === undefined ? data : isDynamic(jq, payload) ? evaluateSlot(jq, task, data, payload, variables) : payload;
}

/** This component holds no credentials. */
function admitHttpArguments(value: unknown, reference: string): void {
  if (!object(value)) reject(reference);
  admitEndpoint(value.endpoint, `${reference}/endpoint`);
}

function admitEndpoint(endpoint: unknown, reference: string): void {
  const uri = object(endpoint) ? endpoint.uri : endpoint;
  if (object(endpoint) && Object.keys(endpoint).some((field) => field !== "uri")) reject(reference);
  if (typeof uri === "string" && !admitsTemplate(uri)) reject(object(endpoint) ? `${reference}/uri` : reference);
}

/** The description's address is text or an expression, as in core. This component holds no credentials. */
function admitOpenApiArguments(value: unknown, reference: string): void {
  if (!object(value)) reject(reference);
  if (value.authentication !== undefined) reject(`${reference}/authentication`);
  const endpoint = object(value.document) ? value.document.endpoint : undefined;
  if (typeof endpoint !== "string" || !admitsTemplate(endpoint)) reject(`${reference}/document/endpoint`);
}

/** Only MCP over HTTP: a server that is a process of its own would need the common sandbox. */
function admitMcpArguments(value: unknown, reference: string): void {
  if (!object(value)) reject(reference);
  const { protocolVersion: version = MCP_VERSION, transport } = value;
  if (version !== MCP_VERSION && !(typeof version === "string" && hasExpression(version))) reject(`${reference}/protocolVersion`);
  if (!object(transport) || !object(transport.http)) reject(`${reference}/transport`);
  admitHttpArguments(transport.http, `${reference}/transport/http`);
}

/** The agent's address, or that of its card. */
function admitA2aArguments(value: unknown, reference: string): void {
  if (!object(value)) reject(reference);
  admitEndpoint(value.server, `${reference}/server`);
  if (value.agentCard === undefined) return;
  // As in core, the card's address is text or an expression.
  const endpoint = object(value.agentCard) ? value.agentCard.endpoint : undefined;
  if (typeof endpoint !== "string" || !admitsTemplate(endpoint)) reject(`${reference}/agentCard/endpoint`);
}

/** Only another workflow. A process or container would need the common sandbox. Only a store can keep a child that this one does not wait for. */
function admitChild(value: unknown, stored: boolean, reference: string): Address {
  if (!object(value) || !object(value.workflow)) reject(reference);
  for (const [field, setting] of Object.entries(value)) if (field !== "workflow" && !(field === "await" && (setting === true || (setting === false && stored)))) reject(`${reference}/${field}`);
  const { namespace, name, version } = value.workflow;
  if (typeof namespace !== "string" || typeof name !== "string" || typeof version !== "string") reject(`${reference}/workflow`);
  return { namespace, name, version };
}

/** A response is checked like any other value. The request was made, so nothing may repeat it. */
function responseValue(value: Json, subject: "HTTP request" | "OpenAPI operation" | "MCP call" | "A2A call"): Json {
  try {
    return sortKeys(bounded(value, "/"));
  } catch {
    throw new OutcomeUnknown(subject, "invalid_response");
  }
}

/** An error as a stored run keeps it. */
function storedError(error: WorkflowExecutionError): Json {
  const { code, message, reference, problem = null, catchView = null } = error;
  return { code, message, reference, problem, catchView, uncatchable: error instanceof UncatchableError } as Json;
}

type StoredError = { code: WorkflowExecutionError["code"]; message: string; reference: string; problem: Record<string, Json> | null; catchView: { status: number; type: string } | null; uncatchable: boolean };

function restoredError(stored: Json): WorkflowExecutionError {
  const { code, message, reference, problem, catchView, uncatchable } = stored as StoredError;
  return new (uncatchable ? UncatchableError : WorkflowExecutionError)(code, message, reference, problem ?? undefined, catchView ?? undefined);
}

/** How the call or workflow of this task ended before a restart, if the stored run knows it. */
function answered({ journal, place }: Run): Json | undefined {
  const answer = journal?.find<{ value?: Json; error?: Json }>(place, "answer");
  if (answer?.error !== undefined) throw restoredError(answer.error);
  return answer?.value;
}

/** Stores an outcome. One that comes after a time limit does not count, so the action stays unresolved. */
function settle({ journal, place, deadlines }: Run, outcome: { value: Json } | WorkflowExecutionError): void {
  if (deadlines?.some(({ signal }) => signal.aborted) || outcome instanceof UncatchableError) return;
  journal?.add(place, "answer", outcome instanceof WorkflowExecutionError ? { error: storedError(outcome) } : outcome);
}

/**
 * An action outside this run. A stored run notes that it is about to be sent and how it ended, and never
 * sends it again: one without a known outcome ends the run.
 */
async function act(task: Task, run: Run, send: (sent: () => void) => Promise<Json>): Promise<Json> {
  const known = answered(run);
  if (known !== undefined) return known;
  if (run.journal?.find(run.place, "sent") !== undefined) {
    throw new UncatchableError("workflow_execution_error", "workflow action has an unresolved execution intent", task.reference, {});
  }
  try {
    const value = await send(() => run.journal?.add(run.place, "sent", task.reference));
    settle(run, { value });
    return value;
  } catch (error) {
    // A call that failed after it was stopped may have failed for that reason only.
    if (error instanceof WorkflowExecutionError && !run.signal?.aborted) settle(run, error);
    throw error;
  } finally {
    // However a stopped call ends, the run was stopped.
    assertRunning(run.signal);
  }
}

async function callHost(task: Task, data: Json, variables: Variables, run: Run, intend: () => void): Promise<Json> {
  const value = callAddresses(task, callInput(run.jq, task, data, variables), data);
  if (task.imported && hasCredentials(value)) throw new WorkflowExecutionError("unsupported_workflow_feature", "external catalog invocation authorization headers are disabled", task.reference);
  if (task.imported && !hasOnlySecureAddresses(value)) throw new WorkflowExecutionError("unsupported_workflow_feature", "external catalogs require absolute HTTPS endpoints", task.reference);
  // Until these send their operation, nothing has changed and the outcome is known.
  let sent = !["openapi", "mcp", "a2a"].includes(task.completion!);
  if (sent) intend();
  const onSend = () => {
    intend();
    sent = true;
  };
  const operation = () => createHash("sha256").update(run.path).digest("hex");
  try {
    if (task.completion === "http") return responseValue(await callHttp(run.http!, value, operation(), run.signal), "HTTP request");
    if (task.completion === "openapi") return responseValue(await callOpenApi(run.http!, value, operation(), run.signal, onSend), "OpenAPI operation");
    if (task.completion === "mcp") return responseValue(await callMcp(run.http!, value, operation(), run.signal, onSend), "MCP call");
    if (task.completion === "a2a") return responseValue(await callA2a(run.http!, value, operation(), run.signal, onSend), "A2A call");
    const say = run.observation?.say?.bind(undefined, task);
    const called = run.observation?.called?.bind(undefined, task);
    return sortKeys(await (task.completion === "agent" ? runAgent(run.host!, value, run.signal, say, called) : completeModel(run.host!, value, run.signal, say)));
  } catch (error) {
    if (error instanceof OutcomeUnknown) {
      throw new UncatchableError("workflow_execution_error", error.message, task.reference, { reason: error.reason });
    }
    if (!(error instanceof ModelCallError || error instanceof ToolCallError)) throw error;
    if (error instanceof ToolRefusedError) {
      throw new WorkflowExecutionError("workflow_execution_error", error.message, task.reference, error.details, { status: 500, type: RUNTIME_ERROR_TYPE });
    }
    const code = error instanceof ToolCallError ? "tool_error" : "model_error";
    throw new WorkflowExecutionError(code, error.message, task.reference,
      error instanceof PromptProfileError ? { reason: error.reason } : error instanceof HttpCallError ? error.details : {}, { status: 500, type: COMMUNICATION_ERROR_TYPE });
  } finally {
    if (sent) for (const deadline of run.deadlines ?? []) if (deadline.signal.aborted) deadline.unresolved ??= task.reference;
  }
}

/** Publishes one event. The data stays as it is. */
async function emitEvent(task: Task, data: Json, variables: Variables, run: Run, intend: () => void): Promise<void> {
  const { definition } = variables.workflow as { definition: { document: { name: string; version: string } } };
  const { name, version } = definition.document;
  // The event has a limit of its own, which counts all of its attributes.
  const properties = evaluateSlot(run.jq, task, data, task.event!, variables, Infinity);
  if (depthOf(properties) > MAX_RECORD_DEPTH) {
    throw new WorkflowExecutionError("expression_error", INVALID_DATA, task.reference, { reason: "invalid_json" }, { status: 400, type: EXPRESSION_ERROR_TYPE });
  }
  intend();
  try {
    await publishEvent(run.events!, properties, `urn:open-workflow-agent:${name}:${version}`, run.identity.owner, run.signal);
  } catch (error) {
    if (error instanceof OutcomeUnknown) {
      throw new UncatchableError("workflow_execution_error", error.message, task.reference, { reason: error.reason });
    }
    if (!(error instanceof EventRejectedError)) throw error;
    throw new WorkflowExecutionError("event_validation_error", error.message, task.reference, {}, { status: 400, type: RUNTIME_ERROR_TYPE });
  } finally {
    for (const deadline of run.deadlines ?? []) if (deadline.signal.aborted) deadline.unresolved ??= task.reference;
  }
}

/** Core's limits for the time at which a wait ends come from what it stores. */
async function pause(task: Task, data: Json, variables: Variables, run: Run): Promise<void> {
  const failed = (message: string, reference: string, details: Record<string, Json>) =>
    new WorkflowExecutionError("workflow_execution_error", message, reference, details, { status: 500, type: RUNTIME_ERROR_TYPE });
  let delay: number | undefined;
  try {
    delay = waitSeconds(evaluateSlot(run.jq, task, data, task.wait!, variables));
  } catch (error) {
    if (!(error instanceof DurationError)) throw error;
    throw new WorkflowExecutionError("workflow_semantic_error", error.message, task.reference, {}, { status: 400, type: VALIDATION_ERROR_TYPE });
  }
  if (delay === undefined) throw failed(`task ${task.name} failed`, "", { task: task.name });
  if (!Number.isFinite(delay)) throw failed("timer arming request is invalid", task.reference, {});
  if (Date.now() / 1000 + delay > Number.MAX_SAFE_INTEGER) {
    throw new WorkflowExecutionError("expression_error", INVALID_DATA, task.reference, { reason: "invalid_json" }, { status: 400, type: EXPRESSION_ERROR_TYPE });
  }
  const known = run.journal?.find<{ due: number }>(run.place, "wait");
  if (known === undefined || known.due > Date.now()) waiting(task, run);
  await sleepUntil(run, "wait", delay);
  run.notify("WorkflowResumed", { ...ofTask(task), reason: "wait_elapsed" });
}

function waiting(task: Task, { notify }: Run): void {
  notify("TaskWaiting", ofTask(task));
  notify("WorkflowWaiting", ofTask(task));
}

/** jq truthiness: only `null` and `false` are false, so a literal string is true. */
function holds(jq: Jq, task: Pick<Task, "reference">, data: Json, condition: Json, variables: Variables): boolean {
  const outcome = isDynamic(jq, condition) ? evaluateSlot(jq, task, data, condition, variables) : condition;
  return outcome !== null && outcome !== false;
}

/** First matching `when` wins; the default applies only when none matches; jq truthiness. */
function selectCase(jq: Jq, task: Task, data: Json, variables: Variables): SwitchCase | undefined {
  for (const item of task.cases ?? []) {
    if (holds(jq, task, data, item.when!, variables)) return item;
  }
  return task.fallback;
}

// Core's reserved names; a binding may not shadow workflow state.
const RESERVED_BINDINGS = new Set([
  "ENV", "owa_native_channels", "input", "output", "context", "task", "workflow", "runtime", "authorization",
  "secrets", "event", "resume_input", "_task_reference", "_task_name", "_execution_reference",
]);

function admitBinding(name: string, reference: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || RESERVED_BINDINGS.has(name)) {
    throw new WorkflowExecutionError("workflow_semantic_error", "invalid or reserved expression binding", reference);
  }
  return name;
}

function compileDataSlot(
  jq: Jq, body: Record<string, unknown>, section: string, key: string, reference: string, names: readonly string[],
): Json | undefined {
  const declaration = body[section];
  if (declaration === undefined) return undefined;
  if (!object(declaration) || Object.keys(declaration).some((field) => field !== key && field !== "schema")) reject(`${reference}/${section}`);
  if (declaration[key] === undefined) return undefined;
  const at = `${reference}/${section}/${key}`;
  const value = bounded(declaration[key], at);
  if (isDynamic(jq, value)) admitSlotExpressions(jq, value, at, names);
  return value;
}

/** The messages of core. A reference within an inline document has one message for everything that is wrong. */
const SCHEMA_ERRORS = {
  invalid: "invalid data schema", reference: "unresolved or invalid inline schema reference",
  target: "schema reference target is not a schema", conflict: "conflicting schema resource identifiers",
} as const;

/** JSON Schema 2020-12, inline or from the documents of the host. No schema is ever fetched. */
function compileDataSchema(body: Record<string, unknown>, section: string, reference: string, documents: SchemaDocuments): Json | undefined {
  const declaration = body[section];
  if (!object(declaration) || declaration.schema === undefined) return undefined;
  const at = `${reference}/${section}/schema`;
  const schema = declaration.schema;
  if (!object(schema)) reject(at);
  if (schema.format !== undefined && schema.format !== "json" && schema.format !== "json:2020-12") reject(`${at}/format`);
  let document: Json;
  if (schema.resource === undefined) {
    if (typeof schema.document !== "boolean" && !object(schema.document)) reject(`${at}/document`);
    document = bounded(schema.document, `${at}/document`);
  } else {
    const endpoint = object(schema.resource) ? schema.resource.endpoint : undefined;
    // Only the host decides how a document is retrieved, so an endpoint has no credentials.
    const uri = object(endpoint) && Object.keys(endpoint).every((key) => key === "uri") ? endpoint.uri : endpoint;
    if (typeof uri !== "string" || !uri.startsWith("https://")) reject(`${at}/resource`);
    document = { $ref: uri };
  }
  try {
    admitDataSchema(document, documents);
  } catch (error) {
    if (!(error instanceof DataSchemaError)) throw error;
    const inline = error.path === "" || error.path.startsWith("/");
    const place = !inline ? error.path : error.outside ? `${at}${error.path}` : `${at}/document${error.path}`;
    if (error.reason === "unsupported" || error.reason === "limit") reject(inline && schema.resource !== undefined ? `${at}/resource` : place);
    if (error.reason === "invalid" && inline) throw new WorkflowExecutionError("workflow_semantic_error", "invalid inline data schema", at);
    throw new WorkflowExecutionError("workflow_semantic_error", SCHEMA_ERRORS[error.reason], place);
  }
  return document;
}

/** A violation is catchable; without a task `reference` it belongs to the workflow and has no instance. */
function enforceSchema(schema: Json | undefined, value: Json, label: string, reference: string): void {
  if (schema === undefined) return;
  let violation;
  try {
    violation = firstViolation(schema, value);
  } catch (error) {
    if (!(error instanceof DataSchemaError)) throw error;
    throw new WorkflowExecutionError("workflow_execution_error", "data schema evaluation limit exceeded", reference);
  }
  if (violation === undefined) return;
  const message = `${label} schema validation failed at ${violation.path}`;
  throw new WorkflowExecutionError(
    "workflow_semantic_error", message, reference, { ...violation, type: VALIDATION_ERROR_TYPE, status: 400 },
    { status: 400, type: VALIDATION_ERROR_TYPE },
  );
}

function compileRetryPolicy(value: unknown, reference: string): RetryPolicy {
  if (!object(value)) reject(reference);
  try {
    return compileRetry(value as Record<string, Json>);
  } catch (error) {
    if (!(error instanceof RetryPolicyError)) throw error;
    throw new WorkflowExecutionError("workflow_semantic_error", error.message, "");
  }
}

/** A time limit in seconds. Core finds a duration it does not accept only when the task starts; here it is rejected before the run. */
function compileTimeout(value: unknown, reference: string): number | undefined {
  if (value === undefined) return undefined;
  if (!object(value)) reject(reference);
  try {
    const limit = seconds(value.after as Json)!;
    if (limit <= Number.MAX_SAFE_INTEGER) return limit;
  } catch (error) {
    if (!(error instanceof RetryPolicyError)) throw error;
  }
  reject(reference);
}

/** What the workflow defines in `use`, with every name it uses known. Entries that nothing names are not checked, as in core. */
function admitReusable(definition: Record<string, Json>, source: Record<string, Json>): Reusable {
  const use = definition.use;
  if (object(use)) {
    for (const [section, entries] of Object.entries(use)) {
      if (!["functions", "extensions", "catalogs", ...REUSABLE_SECTIONS].includes(section) && Object.keys(entries as object).length > 0) reject(`/use/${pointer(section)}`);
    }
  }
  const functions = object(source.use) ? source.use.functions : undefined;
  const reusable = new Reusable(use, object(functions) ? Object.keys(functions) : []);
  refusing(() => reusable.check(definition));
  return reusable;
}

type Identity = { id: string; startedAt: Json; session: string; user: string | null; owner: string; parent: { id: string; task: string } | null };
/** What a stored run remembers of a workflow that it started. */
type Child = Identity & { fingerprint: string };

const newIdentity = ({ session = randomUUID(), user = null, owner = NO_OWNER, parent = null }: Partial<Identity>): Identity =>
  ({ id: randomUUID(), startedAt: startTime(), session, user, owner, parent });

/** The public identity of one run of a workflow. The fields mean the same as in core. */
export type Invocation = Readonly<{
  /** The ID that expressions read as `$workflow.id`. */
  invocationId: string;
  sessionId: string;
  /** Who the host says the run is for. It gives no rights. */
  userId: string | null;
  workflowName: string;
  workflowVersion: string;
  /** SHA-256 of the definition and the schema documents that it uses. The Python engines have the same one. */
  workflowFingerprint: string;
  /** The invocation and the task that started this workflow, if another workflow did. */
  parentInvocationId: string | null;
  parentTaskReference: string | null;
}>;

/** Reports an event of one run of a workflow. */
type Notify = (type: LifecycleEventType, detail?: Detail) => void;
/** Reports the same change in the form of the specification. */
type Specify = (kind: SpecificationEventKind, occurrence?: Occurrence) => void;
type Announce = (workflow: AdmittedWorkflow, identity: Identity) => Readonly<{ notify: Notify; specify: Specify }>;

function announcer({ onInvocation, onLifecycleEvent, onSpecificationEvent }: WorkflowOptions): Announce {
  const [announce, report, reportSpecified] = [heard(onInvocation), heard(onLifecycleEvent), heard(onSpecificationEvent)];
  return (workflow, identity) => {
    const invocation = invocationOf(workflow, identity);
    announce(invocation);
    const { name, namespace, version } = (workflow.definition as { document: { name: string; namespace: string; version: string } }).document;
    const { parent } = identity;
    const origin = {
      invocation_id: invocation.invocationId, session_id: invocation.sessionId, workflow_name: invocation.workflowName, workflow_version: invocation.workflowVersion,
      engine: RUNTIME.metadata.engine, ...(parent === null ? {} : { parent_invocation_id: parent.id, parent_task_reference: parent.task }),
    };
    return {
      notify: onLifecycleEvent === undefined ? () => {} : (type, detail = {}) => report(lifecycleEvent(type, origin, detail)),
      specify: onSpecificationEvent === undefined ? () => {}
        : (kind, occurrence = {}) => reportSpecified(specificationEvent(kind, identity.id, { name, namespace, version }, occurrence)),
    };
  };
}

const ofTask = ({ name, reference }: Pick<Task, "name" | "reference">): Detail => ({ task_name: name, task_reference: reference });

/** Reports how a task or a run began and ended. What the store left unfinished has no end. */
async function reported<T>(
  kind: "Task" | "Workflow", run: Pick<Run, "notify" | "specify" | "count" | "signal" | "deadlines">, detail: Detail, startedAt: Json, place: string, action: () => Promise<T>,
): Promise<T> {
  const { notify, specify, count, signal } = run;
  const lower = kind === "Task" ? "task" : "workflow";
  const occurrence = { reference: detail.task_reference, place };
  const began = { ...occurrence, time: (startedAt as { iso8601: string }).iso8601 };
  const begin = performance.now();
  const end = (more: Detail) => ({ ...detail, duration: elapsed(begin), ...more });
  if (lower === "task") specify("task.created", began);
  notify(`${kind}Started`, detail);
  specify(`${lower}.started`, began);
  let result: T;
  try {
    result = await action();
  } catch (error) {
    if (error instanceof RunStoreError) throw error;
    for (const deadline of run.deadlines ?? []) deadline.check();
    const cancelled = error instanceof WorkflowExecutionError && error.code === CANCELLED.error.code;
    if (cancelled || signal?.aborted) {
      notify(`${kind}Cancelled`, end({ reason: count.ended ? "workflow_end" : "cancelled", ...(cancelled ? { error: { code: CANCELLED.error.code } } : {}) }));
      specify(`${lower}.cancelled`, occurrence);
    } else if (error instanceof WorkflowExecutionError) {
      notify(`${kind}Faulted`, end({ error: { code: error.code } }));
      specify(`${lower}.faulted`, { ...occurrence, error: specificationError(caughtError(error)) });
    }
    throw error;
  }
  notify(`${kind}Completed`, end({}));
  specify(`${lower}.completed`, occurrence);
  return result;
}

function invocationOf({ definition, fingerprint }: AdmittedWorkflow, { id, session, user, parent }: Identity): Invocation {
  const { name, version } = (definition as { document: { name: string; version: string } }).document;
  return {
    invocationId: id, sessionId: session, userId: user, workflowName: name, workflowVersion: version, workflowFingerprint: fingerprint,
    parentInvocationId: parent?.id ?? null, parentTaskReference: parent?.task ?? null,
  };
}

/** What the host says about a run. A stored run keeps what it was started with. */
type Origin = Readonly<{ session?: string; user?: string; owner?: string }>;

function admitOrigin({ session, user, owner = NO_OWNER }: WorkflowOptions): Origin {
  for (const [field, value] of Object.entries({ session, user, owner })) if (value !== undefined) assertText(field, value);
  return { session, user, owner };
}

/** The variables of a whole run. The ID names this run only. */
function runVariables(definition: Json, input: Json, { id, startedAt }: Identity): Variables {
  return { workflow: { id, definition, input, startedAt }, runtime: RUNTIME };
}

const clockOf = (startedAt: Json) => clockAt((startedAt as { epoch: { milliseconds: number } }).epoch.milliseconds);

function startTime(): Json {
  const now = new Date();
  const milliseconds = now.getTime();
  return { iso8601: now.toISOString(), epoch: { seconds: Math.floor(milliseconds / 1000), milliseconds } };
}

/** `if` and `input.from` run before `$input` exists; only `export.as` also sees `$output`. */
function compileDataFlow({ jq, schemas }: Admission, body: Record<string, unknown>, reference: string, outer: readonly string[]): DataFlow {
  const from = compileDataSlot(jq, body, "input", "from", reference, outer);
  const as = compileDataSlot(jq, body, "output", "as", reference, [...outer, "input"]);
  const exported = compileDataSlot(jq, body, "export", "as", reference, [...outer, "input", "output"]);
  const inputSchema = compileDataSchema(body, "input", reference, schemas);
  const outputSchema = compileDataSchema(body, "output", reference, schemas);
  const exportSchema = compileDataSchema(body, "export", reference, schemas);
  let condition: Json | undefined;
  if (body.if !== undefined) {
    if (typeof body.if !== "string") reject(`${reference}/if`);
    condition = bounded(body.if, `${reference}/if`);
    if (isDynamic(jq, condition)) admitSlotExpressions(jq, condition, `${reference}/if`, outer);
  }
  return {
    ...(condition === undefined ? {} : { condition }), ...(from === undefined ? {} : { from }),
    ...(as === undefined ? {} : { as }), ...(exported === undefined ? {} : { exported }),
    ...(inputSchema === undefined ? {} : { inputSchema }), ...(outputSchema === undefined ? {} : { outputSchema }),
    ...(exportSchema === undefined ? {} : { exportSchema }),
  };
}

const RUNTIME = {
  name: "open-workflow-agent",
  version: (createRequire(import.meta.url)("../../package.json") as { version: string }).version,
  metadata: { engine: "langgraph-js" },
};
const RUN_VARIABLES = ["workflow", "runtime"];
const ROOT_SCOPE: Scope = { bindings: RUN_VARIABLES };

/** What compiling the scopes of a workflow shares. `used` collects the functions that something calls, and the references of extensions. */
type Admission = { tasks: number; readonly namesEvent: boolean; readonly events: boolean; readonly stored: boolean; readonly calls: ReadonlyMap<string, NonNullable<Task["completion"]>>; readonly jq: Jq; readonly reusable: Reusable; readonly used: Set<string>; readonly schemas: SchemaDocuments; readonly catalogs: FunctionCatalogs };
/** Where events place a scope: inside a function, below its call, as in core. */
function observedScope(reference: string, { call, body }: Scope): string {
  return call === undefined || body === undefined ? reference : `${call}/${body.slice(body.lastIndexOf("/") + 1)}${reference.slice(body.length)}`;
}

/** `branch` is set for the single task of a `fork` branch or function. The latter has no index in its reference. */
function compileScope(
  value: unknown, reference: string, budget: Admission, depth = 0, branch?: number | "function", scope: Scope = ROOT_SCOPE,
): readonly Task[] {
  if (!Array.isArray(value) || value.length === 0 || depth > MAX_SCOPE_DEPTH) reject(reference);
  const entries: { name: string; body: Record<string, unknown>; reference: string; key: string }[] = [];
  const names = new Map<string, string>();
  for (const [index, entry] of value.entries()) {
    if (!object(entry) || Object.keys(entry).length !== 1) reject(reference);
    const [name, body] = Object.entries(entry)[0];
    const place = branch === "function" ? reference : `${reference}/${branch ?? index}`;
    if (name.length === 0 || Buffer.byteLength(name, "utf8") > 256) reject(place);
    const taskReference = scope.source ?? `${place}/${pointer(name)}`;
    if (names.has(name)) {
      throw new WorkflowExecutionError("workflow_semantic_error", "duplicate task name in scope", taskReference);
    }
    if (!object(body) || ++budget.tasks > MAX_TASKS) reject(taskReference);
    const key = `task_${budget.tasks}`;
    names.set(name, key);
    entries.push({ name, body, reference: taskReference, key });
  }
  return freeze(entries.map((entry, index): Task => {
    const { name, body, reference: taskReference, key } = entry;
    if (Object.keys(body).some((field) => !["set", "do", "raise", "try", "catch", "fork", "switch", "call", "with", "run", "emit", "listen", "foreach", "wait", "for", "while", "then", "metadata", "if", "input", "output", "export", "timeout"].includes(field))) reject(taskReference);
    const isLoop = Object.hasOwn(body, "for");
    const kinds = ["set", "do", "raise", "try", "fork", "switch", "call", "run", "emit", "listen", "wait"].filter((kind) => Object.hasOwn(body, kind));
    // A loop is `for` with its `do` body; `while` is only meaningful on a loop.
    if (isLoop ? kinds.length !== 1 || kinds[0] !== "do" : kinds.length !== 1) reject(taskReference);
    if (Object.hasOwn(body, "while") && !isLoop) reject(taskReference);
    if (Object.hasOwn(body, "with") && !Object.hasOwn(body, "call")) reject(taskReference);
    if (Object.hasOwn(body, "catch") !== Object.hasOwn(body, "try")) reject(taskReference);
    const resolve = (transition: unknown, at: string): { next: string; ends: boolean } => {
      if (typeof transition !== "string") reject(at);
      if (transition === "exit" || transition === "end") return { next: transition === "end" ? END : EXIT, ends: transition === "end" };
      if (transition === "continue") return { next: entries[index + 1]?.key ?? END, ends: false };
      const target = names.get(transition);
      if (target === undefined) {
        throw new WorkflowExecutionError(
          "workflow_semantic_error", "transition target must belong to the current scope", at,
          undefined, undefined, { target: transition },
        );
      }
      return { next: target, ends: false };
    };
    const outer = [...scope.bindings, "context", "task"];
    const visible = [...outer, "input"];
    const flow = compileDataFlow(budget, body, taskReference, outer);
    const timeout = compileTimeout(budget.reusable.resolve(body.timeout, "timeouts", `${taskReference}/timeout`), `${taskReference}/timeout`);
    const { next, ends } = resolve(body.then ?? "continue", `${taskReference}/then`);
    let operation: Pick<Task, "value" | "dynamic" | "children" | "problem" | "attempt" | "handler" | "branches" | "compete" | "cases" | "fallback" | "loop" | "completion" | "imported" | "payload" | "child" | "detached" | "event" | "listener" | "wait">;
    if (isLoop) {
      const spec = body.for;
      if (!object(spec) || typeof spec.in !== "string" || Object.keys(spec).some((field) => !["each", "in", "at"].includes(field))
        || (spec.each !== undefined && typeof spec.each !== "string") || (spec.at !== undefined && typeof spec.at !== "string")) reject(`${taskReference}/for`);
      if (body.while !== undefined && typeof body.while !== "string") reject(`${taskReference}/while`);
      const each = (spec.each ?? "item") as string;
      const position = (spec.at ?? "index") as string;
      admitBinding(each, `${taskReference}/for/each`);
      admitBinding(position, `${taskReference}/for/at`);
      if (each === position) throw new WorkflowExecutionError("workflow_semantic_error", "loop item and index bindings must differ", taskReference);
      // `in` sees the enclosing scope only; `while` and the body also see the loop variables.
      const source = bounded(spec.in, `${taskReference}/for/in`);
      if (isDynamic(budget.jq, source)) admitSlotExpressions(budget.jq, source, `${taskReference}/for/in`, visible);
      const inner = [each, position];
      const guard = body.while === undefined ? undefined : bounded(body.while, `${taskReference}/while`);
      if (guard !== undefined && isDynamic(budget.jq, guard)) admitSlotExpressions(budget.jq, guard, `${taskReference}/while`, [...visible, ...inner]);
      operation = {
        loop: {
          each, at: position, source, ...(guard === undefined ? {} : { guard }),
          children: compileScope(body.do, `${taskReference}/do`, budget, depth + 1, undefined, { ...scope, bindings: [...scope.bindings, ...inner] }),
        },
      };
    } else if (Object.hasOwn(body, "set")) {
      const value = bounded(body.set, `${taskReference}/set`);
      const dynamic = isDynamic(budget.jq, value);
      if (dynamic) admitSlotExpressions(budget.jq, value, `${taskReference}/set`, visible);
      operation = { value, dynamic };
    }
    else if (Object.hasOwn(body, "do")) operation = { children: compileScope(body.do, `${taskReference}/do`, budget, depth + 1, undefined, scope) };
    else if (Object.hasOwn(body, "call")) {
      const called = budget.reusable.functions.get(body.call as string);
      // Besides the workflow's functions, only the calls that the host has made possible.
      const completion = called === undefined ? budget.calls.get(body.call as string) : undefined;
      const imported = called === undefined && completion === undefined ? findFunction(budget, body.call as string, taskReference) : undefined;
      const at = `${taskReference}/with`;
      const payload = body.with === undefined ? undefined : bounded(body.with, at);
      if (completion === "http") admitHttpArguments(body.with, at);
      if (completion === "openapi") admitOpenApiArguments(body.with, at);
      if (completion === "mcp") admitMcpArguments(body.with, at);
      if (completion === "a2a") admitA2aArguments(body.with, at);
      if (payload !== undefined && isDynamic(budget.jq, payload)) admitSlotExpressions(budget.jq, payload, at, visible);
      operation = {
        ...(payload === undefined ? {} : { payload }),
        // Every call gets its own copy of the function, which cannot see the caller's loop and error variables.
        ...(imported !== undefined ? { children: compileImported(body.call as string, imported, taskReference, `${observedScope(taskReference, scope)}/call`, budget, depth + 1, scope.hook) }
          : called === undefined ? { completion } : { children: compileFunction(body.call as string, `${observedScope(taskReference, scope)}/call`, budget, depth + 1, scope.hook) }),
        ...(scope.source === undefined ? {} : { imported: true }),
      };
    }
    else if (Object.hasOwn(body, "run")) {
      const at = `${taskReference}/run`;
      const address = admitChild(body.run, budget.stored, at);
      const input = ((body.run as Record<string, unknown>).workflow as Record<string, unknown>).input;
      const payload = input === undefined ? undefined : bounded(input, `${at}/workflow/input`);
      if (payload !== undefined && isDynamic(budget.jq, payload)) admitSlotExpressions(budget.jq, payload, `${at}/workflow/input`, visible);
      operation = { child: address, ...((body.run as Record<string, unknown>).await === false ? { detached: true } : {}), ...(payload === undefined ? {} : { payload }) };
    }
    else if (Object.hasOwn(body, "emit")) {
      const at = `${taskReference}/emit/event`;
      if (!budget.events || !object(body.emit) || !object(body.emit.event)) reject(taskReference);
      const { event } = body.emit;
      if (event.with === undefined) throw new WorkflowExecutionError("workflow_semantic_error", `emit requires event.with at ${taskReference}`, "");
      // The language allows other fields beside `with` and gives them no meaning.
      const declared = bounded(event, at) as Record<string, Json>;
      admitSlotExpressions(budget.jq, declared, at, visible);
      operation = { event: declared.with };
    }
    else if (Object.hasOwn(body, "listen")) {
      // Core sets `$event` when it takes an event. Loose mode would keep the name as text here.
      if (!budget.stored || (budget.jq.loose && budget.namesEvent)) reject(taskReference);
      const at = `${taskReference}/listen`;
      const { to, read = "data" } = body.listen as { to: unknown; read?: ReadMode };
      const each = `${taskReference}/foreach`;
      const iterator = (body.foreach ?? {}) as Record<string, unknown>;
      const item = admitBinding((iterator.item ?? "item") as string, `${each}/item`);
      const position = admitBinding((iterator.at ?? "index") as string, `${each}/at`);
      if (item === position) throw new WorkflowExecutionError("workflow_semantic_error", "subscription item and index bindings must differ", taskReference);
      const strategy = bounded(to, `${at}/to`);
      admitSlotExpressions(budget.jq, strategy, `${at}/to`, visible);
      const inner = [...scope.bindings, item, position];
      const { do: steps } = iterator;
      operation = {
        listener: {
          to: strategy, read, item, at: position, flow: compileDataFlow(budget, { output: iterator.output, export: iterator.export }, each, [...inner, "context", "task"]),
          children: Array.isArray(steps) && steps.length > 0 ? compileScope(steps, `${each}/do`, budget, depth + 1, undefined, { ...scope, bindings: inner }) : [],
        },
      };
    }
    else if (Object.hasOwn(body, "wait")) {
      const wait = bounded(body.wait, `${taskReference}/wait`);
      if (isDynamic(budget.jq, wait)) admitSlotExpressions(budget.jq, wait, `${taskReference}/wait`, visible);
      operation = { wait };
    }
    else if (Object.hasOwn(body, "switch")) {
      const at = `${taskReference}/switch`;
      if (!Array.isArray(body.switch) || body.switch.length === 0) reject(at);
      const seen = new Set<string>();
      const cases: SwitchCase[] = [];
      let fallback: SwitchCase | undefined;
      for (const [slot, entry] of body.switch.entries()) {
        if (!object(entry) || Object.keys(entry).length !== 1) reject(`${at}/${slot}`);
        const [caseName, caseBody] = Object.entries(entry)[0];
        const caseReference = `${at}/${slot}/${pointer(caseName)}`;
        if (caseName.length === 0 || Buffer.byteLength(caseName, "utf8") > 256 || !object(caseBody)) reject(caseReference);
        if (seen.has(caseName)) throw new WorkflowExecutionError("workflow_semantic_error", "duplicate switch case name", caseReference);
        seen.add(caseName);
        if (Object.keys(caseBody).some((field) => field !== "when" && field !== "then")
          || (caseBody.when !== undefined && typeof caseBody.when !== "string")) reject(caseReference);
        const when = caseBody.when === undefined ? undefined : bounded(caseBody.when, `${caseReference}/when`);
        if (when !== undefined && isDynamic(budget.jq, when)) admitSlotExpressions(budget.jq, when, `${caseReference}/when`, visible);
        const target = resolve(caseBody.then, `${caseReference}/then`);
        const item: SwitchCase = { name: caseName, ...(when === undefined ? {} : { when }), next: target.next, endsWorkflow: target.ends };
        if (when === undefined) {
          if (fallback !== undefined) throw new WorkflowExecutionError("workflow_semantic_error", "switch must have at most one default case", at);
          fallback = item;
        } else cases.push(item);
      }
      operation = { cases, ...(fallback === undefined ? {} : { fallback }) };
    } else if (Object.hasOwn(body, "fork")) {
      const at = `${taskReference}/fork`;
      const fork = body.fork;
      if (!object(fork) || !Array.isArray(fork.branches) || fork.branches.length === 0
        || Object.keys(fork).some((field) => field !== "branches" && field !== "compete")
        || (fork.compete !== undefined && typeof fork.compete !== "boolean")) reject(at);
      operation = {
        ...(fork.compete === true ? { compete: true } : {}),
        branches: fork.branches.map((branch: unknown, slot: number) => compileScope([branch], `${at}/branches`, budget, depth + 1, slot, scope)),
      };
    } else if (Object.hasOwn(body, "try")) {
      const handlerBody = body.catch;
      const at = `${taskReference}/catch`;
      // Core does not treat an empty `catch` as a handler, although the language says that it catches everything.
      if (!object(handlerBody) || Object.keys(handlerBody).length === 0
        || Object.keys(handlerBody).some((field) => !["errors", "as", "when", "exceptWhen", "retry", "do", "then"].includes(field))
        || ["as", "when", "exceptWhen"].some((field) => handlerBody[field] !== undefined && typeof handlerBody[field] !== "string")) reject(at);
      const as = admitBinding((handlerBody.as ?? "error") as string, `${at}/as`);
      const conditions = (body: Record<string, unknown>, from: string): Readonly<{ when?: Json; exceptWhen?: Json }> =>
        Object.fromEntries(["when", "exceptWhen"].filter((field) => body[field] !== undefined).map((field) => {
          const value = bounded(body[field], `${from}/${field}`);
          if (isDynamic(budget.jq, value)) admitSlotExpressions(budget.jq, value, `${from}/${field}`, [...visible, as]);
          return [field, value];
        }));
      const retry = budget.reusable.resolve(handlerBody.retry, "retries", `${at}/retry`);
      const after = handlerBody.then === undefined ? undefined : resolve(handlerBody.then, `${at}/then`);
      operation = {
        attempt: compileScope(body.try, `${taskReference}/try`, budget, depth + 1, undefined, scope),
        handler: {
          filter: compileFilter(handlerBody, at), as,
          ...conditions(handlerBody, at),
          ...(retry === undefined ? {} : { retry: { ...compileRetryPolicy(retry, `${at}/retry`), ...conditions(retry as Record<string, unknown>, `${at}/retry`) } }),
          children: handlerBody.do === undefined ? [] : compileScope(handlerBody.do, `${at}/do`, budget, depth + 1, undefined, { ...scope, bindings: [...scope.bindings, as] }),
          ...(after === undefined ? {} : { next: after.next, endsWorkflow: after.ends }),
        },
      };
    } else {
      // This component supports only literal errors, and in loose mode their texts are expressions.
      if (budget.jq.loose) reject(taskReference);
      const at = `${taskReference}/raise/error`;
      const problem = object(body.raise) && Object.keys(body.raise).length === 1 ? budget.reusable.resolve(body.raise.error, "errors", at) : undefined;
      if (!object(problem)) reject(`${taskReference}/raise`);
      operation = { problem: bounded(problem, at, true) as Record<string, Json> };
    }
    return {
      // Each fork branch is a scope of its own.
      scope: branch === "function" ? scope.call! : observedScope(branch === undefined ? reference : `${reference}/${branch}`, scope),
      name, key, reference: taskReference, definition: body as Json, next, endsWorkflow: ends, flow, ...(timeout === undefined ? {} : { timeout }),
      ...operation, ...compileHooks(body, taskReference, budget, depth, scope),
    };
  }));
}

/** What the workflow's extension adds to a task, if there is one for it. */
function compileHooks(body: Record<string, unknown>, task: string, budget: Admission, depth: number, scope: Scope): Pick<Task, "hooks"> {
  const extension = scope.hook || scope.source !== undefined ? undefined : budget.reusable.extensionOf(body);
  if (extension === undefined) return {};
  budget.used.add(extension.reference);
  return { hooks: compileExtension(extension, observedScope(task, scope), budget, depth + 1) };
}

function compileExtension({ reference, when, before, after }: Extension, task: string, budget: Admission, depth: number): NonNullable<Task["hooks"]> {
  const condition = when === undefined ? undefined : bounded(when, `${reference}/when`);
  if (condition !== undefined) admitSlotExpressions(budget.jq, condition, `${reference}/when`, [...RUN_VARIABLES, "context", "task", "input"]);
  const compile = (phase: "before" | "after", tasks: Json | undefined) => tasks === undefined || (tasks as Json[]).length === 0 ? {}
    : { [phase]: compileScope(tasks, `${reference}/${phase}`, budget, depth, undefined, { ...ROOT_SCOPE, call: task, body: `${reference}/${phase}`, hook: true }) };
  return { ...(condition === undefined ? {} : { when: condition }), ...compile("before", before), ...compile("after", after) };
}

function compileFunction(name: string, call: string, budget: Admission, depth: number, hook?: true): readonly Task[] {
  budget.used.add(name);
  const body = `/use/functions/${pointer(name)}`;
  return compileScope([{ [name]: budget.reusable.functions.get(name) }], "/use/functions", budget, depth, "function", { ...ROOT_SCOPE, call, body, ...(hook && { hook }) });
}

/** The function that a call imports from a catalog of the workflow. */
function findFunction({ catalogs, reusable }: Admission, call: string, reference: string): ImportedFunction {
  const imported = refusing(() => catalogs.find(call));
  if (imported === undefined) reject(reference);
  refusing(() => reusable.resolve(imported.definition.timeout, "timeouts", `${reference}/timeout`));
  return imported;
}

/** The function is a task of its own below the call, which extensions leave alone. */
function compileImported(call: string, { definition }: ImportedFunction, source: string, scope: string, budget: Admission, depth: number, hook?: true): readonly Task[] {
  return compileScope([{ [call]: sortKeys(definition as Json) }], source, budget, depth, "function", { ...ROOT_SCOPE, call: scope, source, ...(hook && { hook }) });
}

/** Reports what is wrong with `use` or a function of a catalog like any other reason to refuse a workflow. */
function refusing<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof ReusableError) throw new WorkflowExecutionError(error.code, error.message, error.reference);
    if (!(error instanceof CatalogError)) throw error;
    throw new WorkflowExecutionError(error.code, error.message, "", undefined, undefined, error.details);
  }
}

type Outcome = { data: Json; context: Json; ended: boolean; /** The scope was left with `exit`. */ exited?: boolean };

function checkTime({ deadlines }: Run): void {
  for (const deadline of deadlines ?? []) deadline.check();
}

/** Fails if this part of the run was stopped, or if its store closes. */
function assertActive(run: Run): void {
  checkTime(run);
  assertRunning(run.signal);
  assertRunning(run.journal?.closing);
}

/** A task in a stopped part of the run has no outcome, however it ended. */
async function unlessStopped<T>(task: Task, run: Run, step: () => Promise<T>): Promise<T> {
  try {
    assertActive(run);
    return await step();
  } finally {
    checkTime(run);
    if (run.signal?.aborted) run.observation?.stopped(task.key);
    assertRunning(run.signal);
  }
}

/** Seconds since `start`, a value of `performance.now()`. */
const elapsed = (start: number) => (performance.now() - start) / 1000;

/** `performance.now()` at the time `at`, in milliseconds since the epoch. A clock that was set back does not add time. */
const clockAt = (at: number) => performance.now() - Math.max(0, Date.now() - at);

/** Waits `delay` seconds. A stored run keeps the time at which this ends, so a restart does not start it anew. */
async function sleepUntil({ journal, place, signal }: Run, kind: string, delay: number): Promise<void> {
  if (journal === undefined) return sleep(delay, signal);
  const timer = journal.once(place, kind, () => ({ due: Date.now() + delay * 1000, delay }));
  // A clock that was set back does not make it longer.
  await sleep(Math.min((timer.due - Date.now()) / 1000, timer.delay), signal === undefined ? journal.closing : AbortSignal.any([signal, journal.closing]));
}

/**
 * Runs `action` with a time limit in seconds since `started`, if there is one. When its time is over its
 * tasks are stopped, and it fails once they have ended.
 */
async function runTimed<T>(run: Run, limit: number | undefined, started: number, timeout: () => WorkflowExecutionError, action: (run: Run) => Promise<T>): Promise<T> {
  if (limit === undefined) return action(run);
  const stop = new AbortController();
  const over = () => elapsed(started) >= limit;
  // An expression blocks the timer, so tasks also look at the clock.
  const deadline: Deadline = { signal: stop.signal, check: () => { if (over()) stop.abort(); } };
  let timer: NodeJS.Timeout | undefined;
  // Node's timers use a coarser clock and may fire a few milliseconds early, so this waits for the rest.
  const watch = () => {
    deadline.check();
    const left = Math.ceil((limit - elapsed(started)) * 1000);
    if (!stop.signal.aborted && left <= MAX_TIMER_MS) timer = setTimeout(watch, Math.max(left, 1));
  };
  watch();
  try {
    // A stored run may continue after its time is over.
    if (!stop.signal.aborted) {
      const result = await action({
        ...run, deadlines: [...(run.deadlines ?? []), deadline],
        signal: run.signal === undefined ? stop.signal : AbortSignal.any([run.signal, stop.signal]),
      });
      if (!over()) return result;
    }
  } catch (error) {
    // As in core, a failure after the time is over is a timeout.
    if (!over() || error instanceof UncatchableError || error instanceof RunStoreError) throw error;
  } finally {
    clearTimeout(timer);
  }
  assertRunning(run.signal);
  assertRunning(run.journal?.closing);
  const unresolved = deadline.unresolved ?? run.journal?.unresolved(run.place);
  if (unresolved !== undefined) {
    throw new UncatchableError("workflow_execution_error", "workflow action exceeded a deadline with an unresolved execution intent", unresolved, {});
  }
  throw timeout();
}

/** `details` has the error's own fields in core's order, which expressions such as `tojson` show. */
function timedOut(message: string, reference: string, details: Record<string, Json>): WorkflowExecutionError {
  return new WorkflowExecutionError("workflow_execution_error", message, reference, { ...details, type: TIMEOUT_ERROR_TYPE, status: 408 });
}

/** The run ends once. A part that has been stopped, such as by another branch, cannot end it. */
function endWorkflow({ count, end, signal }: Run): void {
  assertRunning(signal);
  if (count.ended) return;
  count.ended = true;
  end?.();
}

/** What a task does before `output.as` and `export`, or nothing if its `if` does not hold. */
async function perform(
  task: Task, state: Readonly<{ data: Json; context: Json }>, budget: Run, bindings: Variables, outer: Variables,
): Promise<{ result: Outcome; vars: Variables; next: string; endsWorkflow: boolean; after?: readonly Task[] } | undefined> {
  if (task.flow.condition !== undefined && !holds(budget.jq, task, state.data, task.flow.condition, outer)) return undefined;
  enforceSchema(task.flow.inputSchema, state.data, `task ${task.name} input`, task.reference);
  const data = task.flow.from === undefined ? structuredClone(state.data) : evaluateSlot(budget.jq, task, state.data, task.flow.from, outer);
  let vars: Variables = { ...outer, input: data };
  const { when, before, after } = task.hooks ?? {};
  const applies = task.hooks !== undefined && (when === undefined || holds(budget.jq, task, data, when, { ...vars, task: extendedTask(vars) }));
  if (applies && before !== undefined) {
    const hook = await runHook("before", before, data, budget, bindings, vars);
    // The result of the hook takes the place of the task's own.
    if (hook.exited || hook.ended) return { result: hook, vars, next: task.next, endsWorkflow: task.endsWorkflow };
    state = { data: state.data, context: hook.context };
    vars = { ...vars, context: hook.context };
  }
  if (task.problem !== undefined) {
    const message = task.problem.detail || task.problem.title || task.problem.type;
    throw new WorkflowExecutionError("workflow_execution_error", String(message), task.reference, task.problem);
  }
  let next = task.next;
  let endsWorkflow = task.endsWorkflow;
  let result: Outcome;
  if (task.attempt !== undefined) {
    const attempt = task.attempt;
    const handler = task.handler!;
    const { retry } = handler;
    // Retries, the handler and its conditions continue from the last task that completed directly in `try`.
    const reached: Progress = { data, context: state.context };
    let visible = bindings;
    let firstFailure: number | undefined;
    const { journal } = budget;
    for (let retries = 0; ; retries++) {
      const run: Run = { ...budget, place: `${budget.place}\ntry ${retries}` };
      // A stored run that goes on after this attempt must see the same failure again.
      const known = journal?.find<{ at: number; error: Json; data: Json; context: Json; ended: boolean }>(run.place, "failure");
      try {
        if (known !== undefined) {
          reached.data = known.data;
          reached.context = known.context;
          // A task can fail after it has ended the workflow.
          if (known.ended) budget.count.ended = true;
          throw restoredError(known.error);
        }
        const begin = () => {
          const left = firstFailure === undefined || retry?.duration === undefined ? Infinity : retry.duration - elapsed(firstFailure);
          const limit = retries === 0 ? Infinity : Math.min(left, retry?.attemptDuration ?? Infinity);
          return { at: Date.now(), limit: limit === Infinity ? null : limit };
        };
        const { at, limit } = journal?.once(run.place, "begin", begin) ?? begin();
        result = await runTimed(run, limit ?? undefined, clockAt(at),
          () => timedOut("retry attempt timed out", task.reference, { instance: task.reference, retry_attempt: retries, timeout_seconds: limit }),
          (timed) => runScope(attempt, reached.data, reached.context, { ...timed, place: `${run.place}\ndo` }, visible, reached));
        break;
      } catch (error) {
        if (!(error instanceof WorkflowExecutionError) || error instanceof UncatchableError || (error.problem === undefined && error.catchView === undefined)) throw error;
        const caught = caughtError(error);
        const seen: Variables = { ...vars, context: reached.context, [handler.as]: caught };
        const allowed = (rule: Readonly<{ when?: Json; exceptWhen?: Json }>) =>
          (rule.when === undefined || holds(budget.jq, task, reached.data, rule.when, seen))
          && (rule.exceptWhen === undefined || !holds(budget.jq, task, reached.data, rule.exceptWhen, seen));
        if (Object.entries(handler.filter).some(([key, expected]) => caught[key] !== expected) || !allowed(handler)) throw error;
        const failedAt = known?.at ?? Date.now();
        if (known === undefined) journal?.fail(run.place, { at: failedAt, error: storedError(error), data: reached.data, context: reached.context, ended: budget.count.ended });
        // As in core, a retry also sees the error under the handler's name if an outer scope defines that name.
        visible = { ...bindings, [handler.as]: caught };
        if (retry !== undefined && retries < (retry.count ?? Infinity) && allowed(retry)) {
          firstFailure ??= clockAt(failedAt);
          if (journal?.find(`${budget.place}\ntry ${retries + 1}`, "begin") !== undefined) continue;
          if (journal?.find(run.place, "handle") === undefined) {
            const total = retry.duration ?? Infinity;
            const delay = retryDelay(retry, retries);
            // A delay that would use up the remaining time is not started.
            if (journal?.find(run.place, "delay") !== undefined || delay < total - elapsed(firstFailure)) {
              await sleepUntil(run, "delay", delay);
              if (elapsed(firstFailure) < total) {
                const failed = String(caught.instance);
                budget.notify("TaskRetried", { task_name: failed.slice(failed.lastIndexOf("/") + 1).replaceAll("~1", "/").replaceAll("~0", "~"), task_reference: failed, attempt: retries + 1, error: { code: error.code } });
                budget.specify("task.retried", { reference: failed, place: run.place, attempt: retries + 1 });
                continue;
              }
            }
            journal?.add(run.place, "handle", true);
          }
        }
        // Without `do` the workflow continues with what the tasks in `try` had reached.
        result = handler.children.length === 0 ? { ...reached, ended: false } : await runScope(handler.children, reached.data, reached.context, { ...budget, place: `${budget.place}\ncatch` }, visible);
        if (handler.next !== undefined) {
          next = handler.next;
          endsWorkflow = handler.endsWorkflow === true;
          if (endsWorkflow) endWorkflow(budget);
        }
        break;
      }
    }
  } else if (task.cases !== undefined || task.fallback !== undefined) {
    const chosen = selectCase(budget.jq, task, data, vars);
    if (chosen !== undefined) {
      next = chosen.next;
      endsWorkflow = chosen.endsWorkflow;
      // As in core, the workflow has ended even if this task still fails in `output.as` or `export`.
      if (endsWorkflow) endWorkflow(budget);
    }
    result = { data, context: state.context, ended: false };
  } else if (task.loop !== undefined) {
    const loop = task.loop;
    const source = evaluateSlot(budget.jq, task, data, loop.source, vars);
    if (!Array.isArray(source)) {
      throw new WorkflowExecutionError("workflow_semantic_error", "for.in must evaluate to an array", task.reference, {}, {
        status: 400, type: VALIDATION_ERROR_TYPE,
      });
    }
    result = { data, context: state.context, ended: false };
    for (const [index, item] of source.entries()) {
      const current: Variables = { [loop.each]: item, [loop.at]: index };
      // Observed core behavior: `.` is the data the loop task received, not the running data.
      if (loop.guard !== undefined && !holds(budget.jq, task, data, loop.guard, { ...vars, context: result.context, ...current })) break;
      result = await runScope(loop.children, result.data, result.context, { ...budget, path: `${budget.path}\n${index}`, place: `${budget.place}\n${index}` }, { ...bindings, ...current });
      if (result.ended) break;
    }
  } else if (task.branches !== undefined) {
    result = await runFork(task.branches, task.compete === true, data, state.context, budget, bindings);
  } else if (task.children !== undefined) {
    result = await runScope(task.children, callInput(budget.jq, task, data, vars), state.context, { ...budget, place: `${budget.place}\ndo` }, bindings);
  } else if (task.child !== undefined) {
    result = { data: await runChild(task, task.child, data, callInput(budget.jq, task, data, vars), budget), context: state.context, ended: false };
  } else if (task.event !== undefined) {
    await act(task, budget, async (sent) => {
      await emitEvent(task, data, vars, budget, sent);
      return null;
    });
    result = { data, context: state.context, ended: false };
  } else if (task.listener !== undefined) {
    result = await listen(task, task.listener, data, state.context, vars, budget, bindings);
  } else if (task.wait !== undefined) {
    await pause(task, data, vars, budget);
    result = { data, context: state.context, ended: false };
  } else if (task.completion !== undefined) {
    result = { data: await act(task, budget, (sent) => callHost(task, data, vars, budget, sent)), context: state.context, ended: false };
  } else {
    result = { data: task.dynamic ? evaluateSlot(budget.jq, task, data, task.value!, vars) : structuredClone(task.value!), context: state.context, ended: false };
  }
  return { result, vars, next, endsWorkflow, ...(applies && after !== undefined && { after }) };
}

const extendedTask = (vars: Variables): Json => {
  const task = vars.task as { definition: { [key: string]: Json } };
  return { ...task.definition, ...task };
};

/** Runs the tasks that an extension adds before or after a task. Only their context and an end of the workflow last. */
function runHook(phase: "before" | "after", tasks: readonly Task[], data: Json, run: Run, bindings: Variables, vars: Variables): Promise<Outcome> {
  return runScope(tasks, data, vars.context!, { ...run, extended: extendedTask(vars), place: `${run.place}\n${phase}` }, bindings);
}

/** `output.as` and `export` of a task or of an event, with their schemas. `vars` holds everything but the results. */
function project({ as, outputSchema, exported, exportSchema }: DataFlow, jq: Jq, task: Task, result: Pick<Outcome, "data" | "context">, vars: Variables, extended?: Json): { data: Json; context: Json } {
  const after: Variables = { ...vars, context: result.context, task: extended ?? { ...vars.task as object, output: result.data } };
  const data = as === undefined ? result.data : evaluateSlot(jq, task, result.data, as, after);
  enforceSchema(outputSchema, data, "task output", task.reference);
  const context = exported === undefined ? result.context : evaluateSlot(jq, task, data, exported, { ...after, output: data });
  enforceSchema(exportSchema, context, "task export", task.reference);
  return { data, context };
}

const eventExpressions = (jq: Jq, task: Pick<Task, "reference">, vars: Variables): EventExpressions => ({
  matches: (text, eventPattern) => holds(jq, task, text, "${ test($eventPattern) }", { ...vars, eventPattern }),
  holds: (condition, value) => holds(jq, task, value, condition, vars),
  evaluate: (expression, event) => evaluateSlot(jq, task, event, expression, vars),
});

/**
 * Takes events from the inbox of the store until the strategy has enough, and does the tasks of `foreach` for
 * each one before it looks for the next. After a restart the events that were taken come from the records.
 */
async function listen(
  task: Task, { to, read, item, at, children, flow }: NonNullable<Task["listener"]>, data: Json, context: Json, vars: Variables, run: Run, bindings: Variables,
): Promise<Outcome> {
  const { jq, place } = run;
  // A workflow that listens is only admitted with a store.
  const journal = run.journal!;
  const strategy = eventStrategy(to, (value) => evaluateSlot(jq, task, data, value, vars));
  const expressions = eventExpressions(jq, task, vars);
  run.specify("workflow.correlation-started", { place });
  const completed = (ended: boolean): Outcome => {
    run.specify("workflow.correlation-completed", { place });
    return { data: results, context, ended };
  };
  const next = async (ordinal: number, found: typeof NOTHING_FOUND): Promise<ListenerProgress> => {
    waiting(task, run);
    for (let cursor = journal.listen(place); ; await journal.arrival(cursor, run.signal)) {
      const events = journal.events(cursor);
      for (const { sequence, event } of events) {
        // With many events to read, everything else in this process still gets its turn.
        await setImmediate();
        assertActive(run);
        const { taken, ...state } = considerEvent(strategy, event, found, read, expressions) ?? {};
        cursor = sequence;
        if (taken === undefined) continue;
        const progress = { ...state, sequence, ...(taken ? { event } : {}) } as ListenerProgress;
        journal.take(place, ordinal, progress);
        if (taken) run.notify("WorkflowResumed", { ...ofTask(task), event_name: event.type, reason: "event_received" });
        return progress;
      }
      assertActive(run);
      if (events.length > 0) journal.skip(place, cursor);
    }
  };
  const results: Json[] = [];
  let progress: ListenerProgress = { ...NOTHING_FOUND, sequence: 0, done: needsNoEvent(strategy) };
  for (let ordinal = 1; !progress.done; ordinal++) {
    const own = `${place}\nevent ${ordinal}`;
    progress = journal.find<ListenerProgress & Json>(own, "event") ?? await next(ordinal, progress);
    if (progress.event === undefined) continue;
    const value = readEvent(progress.event, read);
    const current: Variables = { [item]: value, [at]: results.length };
    const reached = children.length === 0 ? { data: value, context, ended: false }
      : await runScope(children, value, context, { ...run, path: `${run.path}\n${results.length}`, place: `${own}\ndo` }, { ...bindings, ...current });
    const projected = project(flow, jq, task, reached, { ...vars, ...current, input: value }, run.extended);
    results.push(projected.data);
    context = projected.context;
    if (reached.ended) return completed(true);
  }
  return completed(false);
}

/**
 * Runs the branches at the same time. The first that fails, or ends the workflow, stops the others. If they
 * compete, so does the first that completes, and only its output counts.
 */
async function runFork(tasks: readonly (readonly Task[])[], compete: boolean, data: Json, context: Json, budget: Run, bindings: Variables): Promise<Outcome> {
  const places = tasks.map((_, index) => `${budget.place}\nbranch ${index}`);
  // A stored run whose fork is decided only finishes the branch that counts.
  const decided = budget.journal?.find<{ branch: number; error?: Json }>(budget.place, "fork");
  if (decided !== undefined) {
    if (decided.error !== undefined) throw restoredError(decided.error);
    const outcome = await runScope(tasks[decided.branch], data, context, { ...budget, place: places[decided.branch] }, bindings);
    return outcome.ended ? outcome : { data: outcome.data, context, ended: false };
  }
  const decide = (branch: number, error?: WorkflowExecutionError) => budget.journal?.decide(
    budget.place, { branch, ...(error === undefined ? {} : { error: storedError(error) }) }, places.filter((_, index) => index !== branch));
  const stops = tasks.map(() => new AbortController());
  const stopOthers = (kept?: number) => { for (const [index, stop] of stops.entries()) if (index !== kept) stop.abort(); };
  let ending: number | undefined;
  let failing: number | undefined;
  const branches = tasks.map((branch, index) => {
    const signal = budget.signal === undefined ? stops[index].signal : AbortSignal.any([budget.signal, stops[index].signal]);
    const end = () => {
      decide(index);
      ending = index;
      stopOthers(index);
      budget.end?.();
    };
    return runScope(branch, data, context, { ...budget, place: places[index], signal, end }, bindings).catch((error: unknown) => {
      failing ??= index;
      throw error;
    });
  });
  try {
    if (compete) {
      const winner = await Promise.race(branches.map((branch, index) => branch.then(() => index)));
      if (ending === undefined) {
        decide(winner);
        stopOthers();
      }
      await Promise.allSettled(branches);
      if (ending === undefined) return { data: (await branches[winner]).data, context, ended: false };
      return branches[ending];
    }
    // Branch contexts are discarded; only the fork's own `export` can change the context.
    const outcomes = await Promise.all(branches);
    if (ending === undefined) return { data: outcomes.map((outcome) => outcome.data), context, ended: false };
  } catch (error) {
    const failed = error instanceof WorkflowExecutionError;
    // While the store closes, the calls of the other branches may still finish.
    if (ending === undefined && (failed || !budget.journal?.closing.aborted)) {
      if (failed) decide(failing!, error);
      stopOthers();
    }
    // The fork settles once every branch has stopped.
    await Promise.allSettled(branches);
    if (ending === undefined) throw error;
  }
  // The workflow ends with the data and context of the branch that ended it.
  return branches[ending];
}

/**
 * Run one scope as a native graph. `bindings` holds the variables of the run and of enclosing loops
 * and handlers: every task derives its own `$task`, `$input` and `$output`, so none is visible to
 * nested tasks.
 */
async function runScope(
  tasks: readonly Task[], input: Json, inherited: Json, budget: Run, bindings: Variables, progress?: Progress,
): Promise<Outcome> {
  const builder = new StateGraph<typeof State.spec, typeof State.State, typeof State.Update, string>(State);
  const { journal } = budget;
  for (const task of tasks) {
    budget.observation?.nodes.set(task.key, task);
    const step = async (state: typeof State.State) => {
      if (budget.count.ended) return { data: state.data, context: state.context, ended: true, next: END };
      const visit = (Object.hasOwn(state.visits, task.key) ? state.visits[task.key] : 0) + 1;
      const visits = { ...state.visits, [task.key]: visit };
      const place = `${budget.place}\n${visit} ${task.key}`;
      // A stored run that stopped during this task has already counted it.
      let startedAt = journal?.find(place, "start");
      if (startedAt === undefined) {
        if (++budget.count.steps > MAX_STEPS) {
          throw new WorkflowExecutionError("workflow_execution_error", "workflow step limit exceeded", task.reference);
        }
        startedAt = startTime();
        journal?.add(place, "start", startedAt);
      }
      return reported("Task", budget, ofTask(task), startedAt, place, async () => {
        const update = await work(state, visits, place, startedAt);
        checkTime(budget);
        assertRunning(budget.signal);
        return update;
      });
    };
    const work = async (state: typeof State.State, visits: Record<string, number>, place: string, startedAt: Json) => {
      const settle = (outcome: Outcome, next: string, endsWorkflow: boolean) => {
        const ended = outcome.ended || endsWorkflow;
        if (progress !== undefined) {
          progress.data = outcome.data;
          progress.context = outcome.context;
        }
        return { data: outcome.data, context: outcome.context, ended, next: ended ? END : next, visits };
      };
      const { name, reference, definition } = task;
      const own = { name, reference, definition, input: state.data, startedAt };
      const outer: Variables = { ...bindings, context: state.context, task: budget.extended ?? own };
      const attempt: Run = { ...budget, path: `${budget.path}\n${visits[task.key]} ${task.key}`, place };
      const done = await runTimed(attempt, task.timeout, clockOf(startedAt), () => timedOut(`task ${name} timed out`, reference, { task: name, timeout_seconds: task.timeout!, instance: reference }),
        (run) => perform(task, state, run, bindings, outer));
      // A skipped task keeps its data and context but still follows its own transition.
      if (done === undefined) return settle({ data: state.data, context: state.context, ended: false }, task.next, task.endsWorkflow);
      const { result, vars, next, endsWorkflow, after } = done;
      const projected = project(task.flow, budget.jq, task, result, vars, budget.extended);
      if (after === undefined || result.ended || budget.count.ended) return settle({ ...projected, ended: result.ended }, next, endsWorkflow);
      const hook = await runHook("after", after, projected.data, attempt, bindings, { ...vars, context: projected.context, task: { ...own, output: result.data } });
      return settle(hook.ended ? hook : { ...hook, data: projected.data }, next, endsWorkflow);
    };
    builder.addNode(task.key, async (state) => {
      if (progress !== undefined) {
        // A stored run may continue after the first task.
        progress.data = state.data;
        progress.context = state.context;
      }
      const update = await unlessStopped(task, budget, () => step(state));
      budget.observation?.completed(task, update.data);
      if (update.ended) endWorkflow(budget);
      return update;
    });
    builder.addConditionalEdges(task.key, (state) => state.next,
      { ...Object.fromEntries([...tasks.map((item) => item.key), END].map((key) => [key, key])), [EXIT]: END });
  }
  builder.addEdge(START, tasks[0].key);
  const initial = { scope: tasks[0].scope, data: structuredClone(input), context: structuredClone(inherited), next: END, ended: false, visits: {} };
  const limits = { recursionLimit: MAX_STEPS + 2 };
  let result: typeof State.State;
  if (journal === undefined) result = await builder.compile().invoke(initial, limits);
  else {
    const graph = builder.compile({ checkpointer: journal.checkpoints });
    const begun = await journal.begun(budget.place);
    // Every scope is a thread of its own. Without input LangGraph continues from its checkpoint.
    result = await outsideCallingGraph(() => graph.invoke(begun ? null : initial,
      { ...limits, configurable: { thread_id: journal.thread(budget.place) }, durability: "sync" })) as typeof State.State;
  }
  return { data: result.data, context: result.context, ended: result.ended, exited: result.next === EXIT };
}

/** A workflow whose complete definition has been admitted. */
type AdmittedWorkflow = Readonly<{
  jq: Jq; definition: Json; source: string; fingerprint: string; tasks: readonly Task[]; extensions: NativeExtensions;
  from?: Json; as?: Json; inputSchema?: Json; outputSchema?: Json; timeout?: number; schedule?: Schedule;
}>;

type HostFunctions = Pick<Admission, "calls" | "events" | "stored"> & Readonly<{ schemas: SchemaSources; catalogFunctions: FunctionDocuments }>;
/** The schema documents of the host, and the text of each that is a part of the fingerprint. */
type SchemaSources = Readonly<{ documents: ReadonlyMap<string, Json>; records: ReadonlyMap<string, string> }>;
const digest = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Admission precedes graph construction and execution. `observed` tells whether the host receives native events. */
function admitWorkflow(jq: Jq, text: string, loaded: Record<string, Json>, { calls, events, stored, schemas: { documents, records }, catalogFunctions }: HostFunctions, observed: boolean): AdmittedWorkflow {
  const definition = sortKeys(loaded) as Record<string, Json>;
  if (Object.keys(definition).some((field) => !["document", "do", "input", "output", "timeout", "use", "evaluate", "schedule"].includes(field))) reject("/");
  const { language = "jq", mode = "strict" } = (definition.evaluate ?? {}) as Record<string, Json>;
  if (language !== "jq") reject("/evaluate/language");
  jq = { ...jq, loose: mode === "loose" };
  const reusable = admitReusable(definition, loaded);
  const extensions = admitExtensions(definition, observed);
  jsonValue(definition, "/");
  const from = compileDataSlot(jq, definition, "input", "from", "", RUN_VARIABLES);
  const as = compileDataSlot(jq, definition, "output", "as", "", [...RUN_VARIABLES, "context"]);
  const timeout = compileTimeout(reusable.resolve(definition.timeout, "timeouts", "/timeout"), "/timeout");
  const schemas = new SchemaDocuments(documents);
  const inputSchema = compileDataSchema(definition, "input", "", schemas);
  const outputSchema = compileDataSchema(definition, "output", "", schemas);
  const admission: Admission = { tasks: 0, namesEvent: JSON.stringify(definition).includes("$event"), calls, events, stored, jq, reusable, used: new Set(), schemas, catalogs: refusing(() => new FunctionCatalogs(sourceValue(text), catalogFunctions)) };
  const tasks = compileScope(definition.do, "/do", admission);
  const schedule = definition.schedule === undefined ? undefined : compileSchedule(jq, definition.schedule as Record<string, Json>);
  // As in core, functions that nothing calls must be valid too, and extensions of no task.
  for (const name of reusable.functions.keys()) if (!admission.used.has(name)) compileFunction(name, "/use/functions", admission, 0);
  for (const extension of reusable.extensions) if (!admission.used.has(extension.reference)) compileExtension(extension, extension.reference, admission, 0);
  const source = workflowSource(text);
  const used = [...schemas.opened].sort(byCodePoint).map((uri) => records.get(uri)!);
  const imports = admission.catalogs.records();
  const resources = used.length === 0 ? "" : `"resources":[${used.join(",")}],`;
  const fingerprint = digest(used.length + imports.length === 0 ? source : `{"imports":[${imports.join(",")}],${resources}"source":${source}}`);
  return { jq, definition, source, fingerprint, tasks, extensions, from, as, inputSchema, outputSchema, timeout, schedule };
}

/** When a schedule starts the workflow. Times are in milliseconds. */
type Schedule = Readonly<{ every: number } | { after: number } | { cron: Cron } | { on: Json; read: ReadMode }>;

function compileSchedule(jq: Jq, { every, after, cron, on, read = "data", ...others }: Record<string, Json>): Schedule {
  const refuse = (message: string) => new WorkflowExecutionError("workflow_semantic_error", message, "/schedule");
  if ([every, after, cron, on].filter((mode) => mode !== undefined).length !== 1 || Object.keys(others).length > 0) throw refuse("schedule requires exactly one scheduling mode");
  if (on !== undefined) {
    // Without any event to wait for it would start runs without end.
    if (needsNoEvent(eventStrategy(on))) reject("/schedule/on");
    admitSlotExpressions(jq, bounded(on, "/schedule/on"), "/schedule/on", RUN_VARIABLES);
    return { on, read: read as ReadMode };
  }
  if (cron !== undefined) {
    const read = readCron(cron as string);
    if (read === undefined || nextTime(read, Date.UTC(2024, 0, 1), zoneClock("UTC")) === undefined) throw refuse("cron expression or deployment timezone is invalid");
    return { cron: read };
  }
  let duration: number | undefined;
  try {
    duration = seconds((every ?? after) as Parameters<typeof seconds>[0]);
  } catch (error) {
    if (!(error instanceof DurationError)) throw error;
    throw new WorkflowExecutionError("workflow_semantic_error", error.message, "");
  }
  if (duration === undefined || !Number.isFinite(duration) || duration <= 0) throw refuse("schedule duration must be greater than zero");
  return every === undefined ? { after: duration * 1000 } : { every: duration * 1000 };
}

/** The workflows of the host. One that cannot run here is refused even if nothing starts it. */
async function admitCatalog(jq: Jq, sources: readonly string[], functions: HostFunctions): Promise<WorkflowCatalog<AdmittedWorkflow>> {
  const catalog = new WorkflowCatalog<AdmittedWorkflow>();
  for (const [index, text] of sources.entries()) {
    try {
      const loaded = await loadWorkflowDefinition(text) as Record<string, Json>;
      // Nobody receives the native events of a child, so it cannot require them.
      const workflow = admitWorkflow(jq, text, loaded, functions, false);
      const { namespace, name, version } = loaded.document as Record<string, string>;
      const refusal = catalog.register({ namespace, name, version }, workflow.source, workflow);
      if (refusal !== undefined) throw new WorkflowExecutionError("workflow_semantic_error", refusal, "/document/version");
    } catch (error) {
      if (error instanceof WorkflowDefinitionError || error instanceof WorkflowExecutionError) error.message = `workflows[${index}]: ${error.message}`;
      throw error;
    }
  }
  return catalog;
}

/** The schema documents of the host. Their addresses are written as in core's configuration. */
function admitSchemas(schemas: Readonly<Record<string, string>>): SchemaSources {
  const entries = Object.entries(schemas);
  if (entries.length > MAX_SCHEMAS || entries.some(([, source]) => typeof source !== "string")
    || entries.reduce((size, [, source]) => size + Buffer.byteLength(source, "utf8"), 0) > MAX_SCHEMAS_BYTES) throw new RangeError("schemas is outside its bound");
  const records = new Map<string, string>();
  const documents = new Map(entries.map(([uri, source]): [string, Json] => {
    const url = URL.parse(uri);
    if (url?.protocol !== "https:" || url.href !== uri || url.hash !== "" || uri.endsWith("#") || url.username !== "" || url.password !== "") {
      throw new TypeError("schemas needs exact https addresses without a fragment or credentials");
    }
    try {
      const document = parseWorkflowDocument(source);
      if (typeof document !== "boolean" && !object(document)) throw new WorkflowDefinitionError("schema resource must be a JSON Schema object or boolean");
      records.set(uri, `{"digest":"${digest(source)}","document":${workflowSource(source)},"uri":${JSON.stringify(uri)}}`);
      return [uri, sortKeys(document as Json)];
    } catch (error) {
      if (error instanceof WorkflowDefinitionError) error.message = `schemas[${uri}]: ${error.message}`;
      throw error;
    }
  }));
  return { documents, records };
}

/** One run of an admitted workflow, from its input schema to its output schema. */
async function runWorkflow(
  { jq, definition, tasks, from, as, inputSchema, outputSchema, timeout }: AdmittedWorkflow, input: Json, variables: Variables, shared: Run,
  start: <T>(run: (observation?: RunObservation) => Promise<T>) => Promise<T>,
): Promise<Json> {
  const started = clockOf((variables.workflow as { startedAt: Json }).startedAt);
  // A failure in either workflow-level slot belongs to no task, so it has no instance.
  enforceSchema(inputSchema, input, "workflow input", "");
  const data = from === undefined ? input : evaluateSlot(jq, { reference: "" }, input, from, variables);
  const result = await start((observation) => runTimed(
    { ...shared, jq, observation }, timeout, started, () => timedOut("workflow timed out", "/do", { timeout_seconds: timeout! }),
    (timed) => runScope(tasks, data, data, { ...timed, place: `${shared.place}\ndo` }, variables)));
  const output = as === undefined ? structuredClone(result.data)
    : evaluateSlot(jq, { reference: "" }, result.data, as, { ...variables, context: result.context });
  enforceSchema(outputSchema, output, "workflow output", "");
  return output;
}

const depthOf = (value: Json): number =>
  value === null || typeof value !== "object" ? 0 : 1 + Math.max(0, ...Object.values(value).map(depthOf));

/**
 * Runs a registered workflow and waits for its output. It shares the host's functions, the time limits
 * and the stop of this run, but no data, variables or step count. As in core, a child that fails has
 * ended, so its failure can be caught whatever it was.
 */
async function runChild(task: Task, address: Address, data: Json, input: Json, run: Run): Promise<Json> {
  const ended = answered(run);
  if (ended !== undefined) return ended;
  const workflow = run.catalog.find(address);
  const { reference } = task;
  const known = run.journal?.find<Child>(run.place, "child");
  if (known !== undefined && (typeof workflow === "string" || workflow.fingerprint !== known.fingerprint)) {
    throw new UncatchableError("workflow_execution_error", "recorded child workflow reference changed", reference, {});
  }
  if (workflow === "missing") {
    throw new WorkflowExecutionError(
      "unsupported_workflow_feature", "nested workflow is not registered in the local workflow catalog", reference,
      { ...address }, { status: 422, type: CONFIGURATION_ERROR_TYPE },
    );
  }
  const failed = (message: string, details: Record<string, Json>) =>
    new WorkflowExecutionError("workflow_execution_error", message, reference, details, { status: 500, type: RUNTIME_ERROR_TYPE });
  if (workflow === "ambiguous") {
    throw failed("latest workflow version has ambiguous semantic precedence", { namespace: address.namespace, name: address.name });
  }
  if (known === undefined) {
    if (run.depth >= MAX_CHILD_DEPTH || (run.journal?.children() ?? run.children.started) >= MAX_CHILDREN) {
      throw failed("child workflow execution budget exhausted", { max_depth: MAX_CHILD_DEPTH, max_children: MAX_CHILDREN });
    }
    run.children.started++;
  }
  // As in core, a child has a session of its own.
  const identity = known ?? { ...newIdentity({ user: run.identity.user, owner: run.identity.owner, parent: { id: run.identity.id, task: reference } }), fingerprint: workflow.fingerprint };
  const { id } = identity;
  if (task.detached) {
    const [text, depth] = [workflow.source, run.depth + 1];
    run.journal!.detachChild(run.place, identity, { workflow: text, fingerprint: workflow.fingerprint, input, depth }, data);
    run.detach!(id, text, workflow, input);
    return data;
  }
  if (known === undefined) run.journal?.startChild(run.place, identity, reference);
  const reporters = run.announce(workflow, identity);
  const journal = run.journal?.of(id);
  const variables = runVariables(workflow.definition, input, identity);
  const shared: Run = {
    // A child that is started again is another run, so its calls are new operations.
    ...run, extended: undefined, path: id, identity, ...reporters, journal, count: { steps: journal?.started() ?? 0, ended: false }, end: undefined, depth: run.depth + 1,
    // The child stops with these too, but only this task answers for what it left unresolved.
    deadlines: run.deadlines?.map(({ signal, check }) => ({ signal, check })),
  };
  let error: Json;
  try {
    // Outside the graph of this workflow, whose events and state are not the child's.
    const output = await reported("Workflow", shared, {}, identity.startedAt, "", () => outsideCallingGraph(() => runWorkflow(workflow, input, variables, shared, (start) => start())));
    if (depthOf(output) <= MAX_RECORD_DEPTH) {
      settle(run, { value: output });
      return output;
    }
    error = NOT_STORED;
  } catch (failure) {
    if (!(failure instanceof WorkflowExecutionError)) throw failure;
    if (failure.problem?.reason === "evaluator_crashed") throw new UncatchableError(failure.code, failure.message, reference, { ...failure.problem });
    error = failure.asDict() as Json;
    if (depthOf(error) > MAX_RECORD_DEPTH) error = NOT_STORED;
  } finally {
    for (const deadline of run.deadlines ?? []) if (deadline.signal.aborted) deadline.unresolved ??= reference;
    assertRunning(run.signal);
  }
  const fault = failed("nested workflow faulted", { invocation_id: id, error });
  settle(run, fault);
  throw fault;
}

/** What core reports for a result it cannot store. */
const NOT_STORED: Json = { code: "workflow_execution_error", message: "invocation state could not be stored", details: {} };

const DEFAULT_WORKFLOW = {
  document: { dsl: "1.0.3", namespace: "open-workflow-agent", name: "default-agent", version: "1.0.0" },
  do: [{ respond: { call: AGENT_CALL } }],
};

export function literalExecutionCapabilities() {
  return {
    engine: "langgraph-js", experimental: true, dsl: "1.0.3",
    tasks: ["set", "do", "raise", "try", "fork", "switch", "for", "call", "run", "emit", "listen", "wait"], waits: "in_process", runs: ["workflow"], detachedRunsRequire: "host_store", transitions: ["continue", "exit", "end", "scope_task_name"],
    expressions: true, expressionScope: ["set", "with", "wait", "emit.event", "listen.to", "foreach.output.as", "foreach.export.as", "run.workflow.input", "switch.when", "for.in", "while", "if", "input.from", "output.as", "export.as", "catch.when", "catch.exceptWhen", "retry.when", "retry.exceptWhen"],
    expressionVariables: ["workflow", "runtime", "task", "context", "input", "output"], jq: "1.8.2", evaluationModes: ["strict", "loose"], dataSchemas: "2020-12-subset", schemaResources: "host_schemas", catalogCalls: "host_functions",
    timeouts: ["workflow", "task"], reusable: [...REUSABLE_SECTIONS, "functions", "extensions"], calls: [MODEL_CALL, AGENT_CALL, HTTP_CALL, OPENAPI_CALL, MCP_CALL, A2A_CALL], httpRequires: "host_allowed_hosts", emitRequires: "host_events", listenRequires: "host_store", schedules: ["after", "every", "cron", "on"], scheduleRequires: "host_store", eventReadModes: ["data", "envelope", "raw"], agentTools: "host_supplied", maxAgentRounds: MAX_AGENT_ROUNDS, callsRequire: "host_model", nativeExtensions: STREAM_PROFILES, nativeExtensionsRequire: "host_observer",
    persistence: "host_store", recovery: "same_call", publicInvocationIdentity: false,
    maxTasks: MAX_TASKS, maxSteps: MAX_STEPS, maxScopeDepth: MAX_SCOPE_DEPTH, maxValueBytes: MAX_VALUE_BYTES, maxWorkflows: MAX_WORKFLOWS, maxChildDepth: MAX_CHILD_DEPTH, maxChildren: MAX_CHILDREN, maxSchemas: MAX_SCHEMAS,
  } as const;
}

export type WorkflowOptions = HostOptions & EventOptions & Readonly<{
  /** Allows `call: http`, `call: openapi`, `call: mcp` and `call: a2a`, only to the hosts it names. */
  http?: HttpPolicy;
  /**
   * The workflows, as JSON or YAML, that `run: workflow` can start. Each must be able to run here with
   * the other options. A workflow that starts another one gets a catchable error if it is not in here.
   */
  workflows?: readonly string[];
  /**
   * The documents, as JSON or YAML, that `schema.resource` and references in data schemas can use, by
   * their exact `https` address. Nothing is fetched: a workflow that needs another one is rejected.
   */
  schemas?: Readonly<Record<string, string>>;
  /**
   * The functions of the catalogs in `use.catalogs`, as JSON or YAML, by the exact `https` address of their
   * `function.yaml`. Nothing is fetched: a workflow that calls another one is rejected. A function is one call
   * of HTTP, OpenAPI, MCP or A2A, and reaches only `https` addresses at the hosts in `http`.
   */
  catalogFunctions?: Readonly<Record<string, string>>;
  /**
   * Receives the native events of a workflow that requires `langgraph.streams@1.0.0`, in order and all
   * of them before the run settles. A workflow that requires them is rejected without it. A slow
   * callback slows the run down. If it throws, or its promise rejects, it gets no more events and the
   * run continues; its promise is not awaited.
   */
  onObservation?: Observer;
  /**
   * Keeps the run in a file. The same call, with the same name in `run`, then continues the run after a
   * restart, or gives the result of a run that has ended. Such a run cannot require native events. Only a
   * stored run can `listen`: it takes the events that the host gives to `store.receive`. Only a stored run can
   * start a workflow with `await: false`. That one is a run of its own, named by its ID, and goes on after this call.
   */
  storage?: Readonly<{ store: WorkflowStore; run: string }>;
  /** The session that the run belongs to. A run without one gets a session of its own. */
  session?: string;
  /** Who the run is for, also for the workflows that it starts. It gives no rights. */
  user?: string;
  /**
   * Whose run it is, as authenticated by the host. Its listeners only take events that `store.receive` got for this
   * owner, its children belong to the same one, and a stored run is not given to another one.
   */
  owner?: string;
  /**
   * Receives the identity of the run before its first task, and that of each workflow that it starts. A stored run
   * reports the same one again when it goes on or has ended. What it throws is ignored.
   */
  onInvocation?: (invocation: Invocation) => void;
  /**
   * Receives core's common lifecycle events of the run and of each workflow that it starts, in order. They hold no
   * data of the workflow. What it throws is ignored. A run that goes on after a restart starts again with
   * `WorkflowStarted`, and its unfinished tasks with `TaskStarted`.
   */
  onLifecycleEvent?: (event: LifecycleEvent) => void;
  /**
   * Receives the same changes as the events that Open Workflow 1.0.3 defines, `io.serverlessworkflow.…`. An event that
   * is repeated after a restart has the ID that it had. What it throws is ignored.
   */
  onSpecificationEvent?: (event: SpecificationEvent) => void;
  /** Receives the outcome of each run that was started with `await: false` and ends in this process. What it throws is ignored. */
  onRun?: (run: string, outcome: Outcomes) => void;
}>;

/** The native extensions of a workflow, from `document.metadata.owa`. */
function admitExtensions({ document, do: tasks }: Record<string, Json>, observed: boolean): NativeExtensions {
  const { metadata } = document as Record<string, Json>;
  const owa = object(metadata) ? metadata.owa : undefined;
  let extensions: NativeExtensions;
  try {
    extensions = admitNativeExtensions(owa, observed ? STREAM_PROFILES : [], tasks as Json[]);
  } catch (error) {
    if (!(error instanceof NativeExtensionError)) throw error;
    const { reference = "", ...details } = error.details;
    throw new WorkflowExecutionError(error.code, error.message, reference, undefined, undefined, details);
  }
  if (Object.keys((owa as { nativeExtensionData?: object } | undefined)?.nativeExtensionData ?? {}).some((key) => key !== STREAM_CUSTOM)) reject("/document/metadata/owa");
  return extensions;
}

type Outcomes = { output: Json } | { error: WorkflowExecutionError };
/** A workflow that can run with the options of a host. */
type Prepared = Readonly<{
  text: string; workflow: AdmittedWorkflow; catalog: WorkflowCatalog<AdmittedWorkflow>; report?: Observer; caller?: AbortSignal;
  host?: ModelHost; http?: HttpHost; events?: EventHost;
  /** Reports how a run ended that nothing waits for. */
  tell: (run: string, outcome: Outcomes) => void;
  announce: Announce; origin: Origin;
}>;

/** No run depends on its observer. */
const heard = <T extends unknown[]>(observer: ((...values: T) => void) | undefined) => (...values: T): void => {
  try {
    observer?.(...values);
  } catch { /* It is not a part of the run. */ }
};

async function prepare(source: string | undefined, options: WorkflowOptions): Promise<Prepared> {
  // No depth limit here (`-Infinity`): the model profile has a lower one and reports it as core does.
  const host = admitHost(options, (value) => jsonValue(value, "/", -Infinity));
  const http = admitHttp(options.http);
  const events = admitEvents(options);
  const workflows = [...options.workflows ?? []];
  if (workflows.length > MAX_WORKFLOWS || workflows.some((workflow) => typeof workflow !== "string")) throw new RangeError("workflows is outside its bound");
  if (options.onObservation !== undefined && typeof options.onObservation !== "function") throw new TypeError("onObservation must be a function");
  const report = options.onObservation === undefined ? undefined : AsyncLocalStorage.bind(options.onObservation);
  // Aborting the graph that called this component also stops the run.
  const caller: AbortSignal | undefined = getConfig()?.signal;
  const jq = await loadExpressions();
  const calls = new Map<string, NonNullable<Task["completion"]>>([
    ...(host === undefined ? [] : [[MODEL_CALL, "llm"], [AGENT_CALL, "agent"]] as const), ...(http === undefined ? [] : [[HTTP_CALL, "http"], [OPENAPI_CALL, "openapi"], [MCP_CALL, "mcp"], [A2A_CALL, "a2a"]] as const),
  ]);
  const functions: HostFunctions = { calls, events: events !== undefined, stored: options.storage !== undefined, schemas: admitSchemas(options.schemas ?? {}), catalogFunctions: await admitFunctions(options.catalogFunctions ?? {}) };
  const text = source ?? JSON.stringify(DEFAULT_WORKFLOW);
  const workflow = admitWorkflow(jq, text, await loadWorkflowDefinition(text) as Record<string, Json>, functions, report !== undefined);
  const catalog = await admitCatalog(jq, workflows, functions);
  // The events before a restart would be missing.
  if (options.storage !== undefined && workflow.extensions.required.size > 0) reject("/document/metadata/owa");
  return { text, workflow, catalog, report, caller, host, http, events, tell: heard(options.onRun), announce: announcer(options), origin: admitOrigin(options) };
}

/**
 * Experimental execution component; no public plan. A run that is not stored ends with this call. A stored
 * run that has not ended rejects with a `RunStoreError`, and the same call continues it. A workflow with a
 * `schedule` runs once, now; `runSchedule` follows the schedule.
 */
export async function executeLiteralWorkflow(
  source: string | undefined, input: unknown,
  options: WorkflowOptions = {},
): Promise<{ status: "completed"; output: Json }> {
  const prepared = await prepare(source, options);
  return execute(prepared, sortKeys(bounded(input, "/input")), options.storage, prepared.origin);
}

async function execute(
  prepared: Prepared, selectedInput: Json, storage: WorkflowOptions["storage"], origin: Origin = {},
): Promise<{ status: "completed"; output: Json }> {
  const { text, workflow, catalog, report, caller, host, http, events, tell, announce } = prepared;
  const { jq } = workflow;
  const stored = storage?.store.open(storage.run, text, workflow.fingerprint, selectedInput, origin, () => newIdentity(origin));
  const identity = (stored?.identity ?? newIdentity(origin)) as Identity;
  const reporters = announce(workflow, identity);
  if (stored !== undefined && "outcome" in stored) {
    const { output, error } = stored.outcome as { output: Json; error?: Json };
    if (error !== undefined) throw restoredError(error);
    return { status: "completed", output };
  }
  const journal = stored?.journal;
  const signal = stored === undefined ? caller : AbortSignal.any([stored.cancelled, ...(caller === undefined ? [] : [caller])]);
  /** Once a run is cancelled that is its outcome. `end` then only removes what the run stored while it stopped. */
  const finish = (outcome: { output: Json } | { error: Json }) => {
    stored?.end(outcome);
    if (stored?.cancelled.aborted) throw restoredError(CANCELLED.error);
  };
  // It does not end with the graph that called this component, and what stops it leaves it unfinished.
  const detach = storage && ((run: string, text: string, workflow: AdmittedWorkflow, input: Json) => storage.store.detach(() =>
    execute({ ...prepared, text, workflow, caller: undefined }, input, { store: storage.store, run }).then(({ output }) => tell(run, { output }), (error: unknown) => {
      if (error instanceof WorkflowExecutionError) tell(run, { error });
    })));
  const shared: Run = {
    jq, path: identity.id, place: "run", journal, count: { steps: journal?.started() ?? 0, ended: false }, host, http, events, signal, catalog,
    depth: stored?.depth ?? 0, children: { started: 0 }, detach, announce, ...reporters, identity,
  };
  const run = async (): Promise<{ status: "completed"; output: Json }> => {
    const output = await runWorkflow(workflow, selectedInput, runVariables(workflow.definition, selectedInput, identity), shared,
      (start) => outsideCallingGraph(() => report === undefined || workflow.extensions.required.size === 0 ? start() : observeRun(workflow.extensions, report, start)));
    finish({ output });
    return { status: "completed", output };
  };
  /** Every run that ends does so with an output or with a `WorkflowExecutionError`. */
  const settled = () => run().catch((error: unknown) => {
    if (error instanceof RunStoreError) throw error;
    if (stored?.cancelled.aborted) finish(CANCELLED);
    if (stored !== undefined && !(error instanceof WorkflowExecutionError) && (signal?.aborted || journal!.closing.aborted)) {
      throw new RunStoreError("stopped", "the run was stopped before it ended");
    }
    const failure = error instanceof WorkflowExecutionError ? error : new WorkflowExecutionError("workflow_execution_error", "native JavaScript workflow execution failed", "/do");
    finish({ error: storedError(failure) });
    throw failure;
  });
  try {
    // What stops the caller does not cancel the run: a stored one can go on, and any other has failed.
    return await reported("Workflow", { ...shared, signal: undefined }, {}, identity.startedAt, "", settled);
  } finally {
    stored?.release();
  }
}

/** How many runs of a schedule go on at the same time. The others start when one of these has ended. As in core. */
const MAX_SCHEDULED_RUNS = 16;
/** The clock can be set while a schedule waits, so it looks at it this often, in seconds. */
const CLOCK_INTERVAL = 60;

export type ScheduleOptions = Omit<WorkflowOptions, "storage" | "onObservation" | "onRun" | "session" | "user"> & Readonly<{
  /** Where the schedule and its runs are kept. The runs have the name of the schedule and a number, such as `daily/1`. */
  storage: Readonly<{ store: WorkflowStore; schedule: string }>;
  /** The time zone of `cron`, such as `Europe/Berlin`; UTC if it is missing. */
  timezone?: string;
  /** Receives the outcome of each run that ends during this call, also of those that were started with `await: false`. What it throws is ignored. */
  onRun?: (run: string, outcome: Outcomes) => void;
}>;

/**
 * Follows the `schedule` of a workflow until it ends: `cancelled`, or `faulted` or `cancelled` with the run that
 * `after` waits for. If the store closes before that it rejects with a `RunStoreError`, and the same call
 * continues the schedule. It then starts all runs that were due in between.
 */
export async function runSchedule(source: string, input: unknown, options: ScheduleOptions): Promise<{ status: "faulted" | "cancelled" }> {
  const { store, schedule: name } = options.storage;
  const { timezone = "UTC" } = options;
  const clock = zoneClock(timezone);
  const prepared = await prepare(source, { ...options, storage: { store, run: name }, onObservation: undefined } as WorkflowOptions);
  const { workflow, text, caller, tell } = prepared;
  const owner = prepared.origin.owner!;
  const { schedule } = workflow;
  if (schedule === undefined) throw new WorkflowExecutionError("workflow_semantic_error", "workflow schedule must be an object", "/schedule");
  const value = sortKeys(bounded(input, "/input"));
  /** When the run after the one that is due at `due` is due. */
  const following = (due: number): number | null => {
    if ("every" in schedule) return due + schedule.every;
    if (!("cron" in schedule)) return null;
    const next = nextTime(schedule.cron, due, clock);
    if (next === undefined) throw new WorkflowExecutionError("workflow_execution_error", "schedule next instant is invalid", "/schedule");
    return next;
  };
  const listener = "on" in schedule ? scheduleListener(workflow, schedule, value) : undefined;
  const now = Date.now();
  const stored = store.openSchedule(name, {
    owner, workflow: text, fingerprint: workflow.fingerprint, input: value, timezone,
    due: "after" in schedule ? now + schedule.after : following(now), pause: "after" in schedule ? schedule.after : null,
  }, () => newIdentity({ owner }));
  const stop = AbortSignal.any([stored.cancelled, stored.closing, ...(caller === undefined ? [] : [caller])]);
  const running = new Map<string, Promise<void>>();
  let failure: { error: unknown } | undefined;
  /** Aborts when a run has ended since the schedule last looked at its state. */
  let wake = new AbortController();
  const start = (run: string, data: Json) => {
    running.set(run, execute(prepared, data, { store, run }).then(({ output }) => tell(run, { output }), (error: unknown) => {
      if (error instanceof WorkflowExecutionError) tell(run, { error });
      else failure ??= { error };
    }).finally(() => {
      running.delete(run);
      wake.abort();
    }));
  };
  try {
    while (!stop.aborted && failure === undefined) {
      wake = new AbortController();
      const { status, due } = stored.state();
      if (status !== "active") break;
      const free = MAX_SCHEDULED_RUNS - running.size;
      const waiting = free === 0 ? [] : stored.unfinished(MAX_SCHEDULED_RUNS).filter(({ run }) => !running.has(run));
      for (const { run, input: data } of waiting.slice(0, free)) start(run, data);
      if (running.size < MAX_SCHEDULED_RUNS) {
        if (due !== null && due <= Date.now()) {
          stored.begin(value, following(due));
          continue;
        }
        if (await listener?.(stored, stop)) continue;
      }
      // Without a free place only the end of a run matters, also if the next one is late.
      const full = running.size >= MAX_SCHEDULED_RUNS;
      const either = AbortSignal.any([stop, wake.signal]);
      await Promise.race([
        sleep(full || due === null ? CLOCK_INTERVAL : Math.min((due - Date.now()) / 1000, CLOCK_INTERVAL), either).catch(() => {}),
        ...(listener === undefined || full ? [] : [stored.arrival(stored.trigger().cursor, either)]),
      ]);
      wake.abort();
    }
    await Promise.all(running.values());
    if (failure !== undefined) throw failure.error;
    const { status } = stored.state();
    if (status === "active") throw new RunStoreError("stopped", "the schedule was stopped before it ended");
    return { status };
  } finally {
    // An error of the schedule itself does not stop the runs that go on.
    await Promise.all(running.values());
    stored.release();
  }
}

/** Looks at the next events for a schedule with `on`. True if there were any. */
function scheduleListener({ jq, definition }: AdmittedWorkflow, { on, read }: Extract<Schedule, { on: Json }>, input: Json): (stored: StoredSchedule, stop: AbortSignal) => Promise<boolean> {
  const task = { reference: "/schedule/on" };
  const vars: Variables = { workflow: { definition, input }, runtime: RUNTIME };
  const strategy = eventStrategy(on, (value) => evaluateSlot(jq, task, input, value, vars));
  const expressions = eventExpressions(jq, task, vars);
  return async (stored, stop) => {
    const { found, events, next, cursor } = stored.trigger();
    let last = cursor;
    for (const { sequence, event } of next) {
      // With many events to read, everything else in this process still gets its turn.
      await setImmediate();
      if (stop.aborted) return true;
      const { taken, done, ...state } = considerEvent(strategy, event, found, read, expressions) ?? {};
      last = sequence;
      if (taken === undefined) continue;
      const selected = taken ? [...events, event] : events;
      if (done) stored.begin(selected.map((one) => readEvent(one, read)), null, sequence);
      else stored.advance(sequence, { found: state as Found, events: selected });
      return true;
    }
    if (next.length > 0) stored.advance(last);
    return next.length > 0;
  };
}
