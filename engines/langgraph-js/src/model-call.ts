import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { Json } from "./expressions.js";

/** `signal` aborts when the answer is no longer needed: at the time limit, or when the run stops. */
export type ActionOptions = Readonly<{ signal: AbortSignal }>;
type ModelOptions = ActionOptions & Readonly<{
  /**
   * Reports the next part of the answer's text while the model is still writing it. It is present
   * only when the run reports messages. A text answer is reported at the end if this was not used.
   */
  publishText?: (text: string) => void;
}>;

/** A model supplied by the host. This package ships no provider client and reads no credentials. */
export interface WorkflowModel {
  complete(prompt: Json, options: ModelOptions): Promise<unknown>;
}

/** A tool the host approves for agent calls. A workflow or a model can name one but never add one. */
export interface AgentTool {
  readonly name: string;
  /** The model writes `request`, so the tool must check it. Returning nothing gives the model `null`. */
  invoke(request: Json, options: ActionOptions): Promise<unknown>;
}

export type HostOptions = Readonly<{
  /** Without a model, a workflow that calls one is rejected before it starts. */
  model?: WorkflowModel;
  modelTimeoutMs?: number;
  agentInstruction?: string;
  /** Listed to the model in this order. */
  agentTools?: readonly AgentTool[];
  toolTimeoutMs?: number;
}>;

/**
 * A known model failure, which a workflow may catch. The message becomes the public error message,
 * so a model must not put credentials or provider response text in it.
 */
export class ModelCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelCallError";
  }
}

/** A known tool failure, which a workflow may catch. The same rule applies to its message. */
export class ToolCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolCallError";
  }
}

/** A tool of this package refused a request and did nothing. A workflow gets the error that core gives. */
export class ToolRefusedError extends ToolCallError {
  constructor(message: string, readonly details: Readonly<Record<string, string>>) {
    super(message);
    this.name = "ToolRefusedError";
  }
}

/** The model was not asked, because the prompt is outside core's finite profile. */
export class PromptProfileError extends ModelCallError {
  constructor(readonly reason: "data_limit" | "invalid_data") {
    super("model response is outside the finite adapter profile"); // Core's message, for prompts too.
    this.name = "PromptProfileError";
  }
}

/** The action may have happened but gave no usable answer, so a workflow must not catch and repeat it. */
export class OutcomeUnknown extends Error {
  constructor(subject: "model" | "agent tool" | "HTTP request" | "OpenAPI operation" | "MCP call" | "A2A call" | "event publication", readonly reason: string, message?: string) {
    super(message ?? `${subject} ${reason === "invalid_response" ? "returned an unusable outcome" : "outcome remains unresolved"}`);
    this.name = "OutcomeUnknown";
  }
}

/**
 * This part of the run is over: another branch of its fork failed, or the graph that called this
 * component was aborted. It is not a workflow error, so no `catch` handles it.
 */
export class RunStopped extends Error {}

export function assertRunning(run: AbortSignal | undefined): void {
  if (run?.aborted) throw new RunStopped("the run was stopped");
}

// Core's defaults and limits when a deployment configures `model.bounds`.
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_AGENT_INSTRUCTION = "You are a helpful assistant.";
const MAX_AGENT_INSTRUCTION_BYTES = 65_536;
const MAX_DATA_BYTES = 1_048_576;
const MAX_DATA_NODES = 65_536;
const MAX_DATA_DEPTH = 32;
const MAX_REQUESTS = 16;
const MAX_REQUEST_BYTES = 65_536;
const MAX_REQUEST_NAME_BYTES = 128;
const MAX_TOOLS = 64;
const MESSAGE_PARTS = /[^]{1,4096}/gu;
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;
export const MAX_AGENT_ROUNDS = 8;

/** Fails unless a host value is plain, finite JSON. */
type Admit = (value: unknown) => asserts value is Json;
type JsonObject = { [key: string]: Json };
export type ModelHost = Readonly<{
  complete: WorkflowModel["complete"];
  modelTimeoutMs: number;
  instruction: string;
  tools: ReadonlyMap<string, AgentTool["invoke"]>;
  toolTimeoutMs: number;
  abort: (call: AbortController) => void;
  admit: Admit;
}>;

export function timeLimit(value: number | undefined, name: string): number {
  const selected = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(selected) || selected <= 0 || selected > MAX_TIMEOUT_MS) throw new RangeError(`${name} is outside its bound`);
  return selected;
}

/**
 * Checks the host's options and copies its tool list, so a later change cannot add a tool to a run.
 * Call it in the host's own context: its model and tools run there. Otherwise a graph that a tool
 * runs would become a subgraph of this run and lose its saved state.
 */
export function admitHost(options: HostOptions, admit: Admit): ModelHost | undefined {
  const modelTimeoutMs = timeLimit(options.modelTimeoutMs, "modelTimeoutMs");
  const toolTimeoutMs = timeLimit(options.toolTimeoutMs, "toolTimeoutMs");
  const instruction = options.agentInstruction ?? DEFAULT_AGENT_INSTRUCTION;
  if (typeof instruction !== "string" || Buffer.byteLength(instruction, "utf8") > MAX_AGENT_INSTRUCTION_BYTES) {
    throw new RangeError("agentInstruction is outside its bound");
  }
  const supplied: readonly AgentTool[] = options.agentTools ?? [];
  if (!Array.isArray(supplied) || supplied.length > MAX_TOOLS) throw new RangeError("agentTools is outside its bound");
  const tools = new Map<string, AgentTool["invoke"]>();
  for (const tool of supplied as readonly AgentTool[]) {
    if (typeof tool?.name !== "string" || !TOOL_NAME.test(tool.name) || tools.has(tool.name) || typeof tool.invoke !== "function") {
      throw new RangeError("agentTools has an invalid or repeated tool");
    }
    tools.set(tool.name, AsyncLocalStorage.bind(tool.invoke.bind(tool)));
  }
  const { model } = options;
  if (model === undefined) return undefined;
  return {
    complete: AsyncLocalStorage.bind((prompt: Json, action: ModelOptions) => model.complete(prompt, action)),
    // Listeners the host adds to a call's signal run where the host's own code runs.
    abort: AsyncLocalStorage.bind((call: AbortController) => call.abort()),
    modelTimeoutMs, instruction, tools, toolTimeoutMs, admit,
  };
}

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Why JSON is outside core's finite profile for model data, or `undefined` when it fits. */
function profileViolation(value: Json, limit: number): "data_limit" | "invalid_data" | undefined {
  const pending: { item: Json; depth: number }[] = [{ item: value, depth: 0 }];
  let nodes = 0;
  let bytes = 0;
  let unsafeNumber = false;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { item, depth } = next;
    if (++nodes > MAX_DATA_NODES || depth > MAX_DATA_DEPTH) return "data_limit";
    if (typeof item === "string") {
      // Text that cannot be encoded as UTF-8 would change silently when stored or sent on.
      if (Buffer.from(item, "utf8").toString("utf8") !== item) return "invalid_data";
      bytes += Buffer.byteLength(item, "utf8");
      if (bytes > limit) return "data_limit";
    } else if (typeof item === "number") {
      unsafeNumber ||= !Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item));
    } else if (typeof item === "object" && item !== null) {
      // Core counts an object's keys as values one level down.
      const children = Array.isArray(item) ? item : [...Object.keys(item), ...Object.values(item)];
      if (children.length > 2 * MAX_DATA_NODES) return "data_limit";
      for (const child of children) pending.push({ item: child, depth: depth + 1 });
    }
  }
  if (unsafeNumber) return "invalid_data";
  return Buffer.byteLength(JSON.stringify(value), "utf8") > limit ? "data_limit" : undefined;
}

/** What a request passes to its tool. */
function requestValue(request: JsonObject): Json {
  if (Object.hasOwn(request, "arguments")) return request.arguments;
  return Object.hasOwn(request, "input") ? request.input : {};
}

function validRequest(request: Json): request is JsonObject {
  if (!isObject(request) || Object.keys(request).some((key) => !["name", "arguments", "input"].includes(key))) return false;
  const { name } = request;
  return typeof name === "string" && name !== "" && Buffer.byteLength(name, "utf8") <= MAX_REQUEST_NAME_BYTES
    && !(Object.hasOwn(request, "arguments") && (Object.hasOwn(request, "input") || !isObject(request.arguments)))
    && profileViolation(requestValue(request), MAX_REQUEST_BYTES) === undefined;
}

/** The tool requests in an answer. One bad request makes the whole answer unusable, so no tool runs. */
function toolRequests(answer: Json): readonly JsonObject[] {
  if (!isObject(answer)) return [];
  const single = Object.hasOwn(answer, "tool_call");
  const list = Object.hasOwn(answer, "tool_calls");
  if (!single && !list) return [];
  const requests = list ? answer.tool_calls : [answer.tool_call];
  if ((single && list) || !Array.isArray(requests) || requests.length === 0 || requests.length > MAX_REQUESTS || !requests.every(validRequest)) {
    throw new OutcomeUnknown("model", "invalid_response");
  }
  return requests;
}

/**
 * Runs one host action within its time limit. Only a `Known` failure keeps its message. If the run
 * stops, the action is told to end, and the run still waits for it within the same time limit.
 */
export async function dispatch(
  abort: ModelHost["abort"], run: AbortSignal | undefined,
  subject: "model" | "agent tool" | "event publication", Known: abstract new (message: string) => Error, timeoutMs: number,
  action: (options: ActionOptions) => Promise<unknown>,
): Promise<unknown> {
  assertRunning(run);
  const call = new AbortController();
  const stop = () => abort(call);
  run?.addEventListener("abort", stop, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      // Settle first: a host that rejects on abort must not change the reported reason.
      fail(new OutcomeUnknown(subject, "timeout"));
      stop();
    }, timeoutMs);
  });
  try {
    return await Promise.race([(async () => action({ signal: call.signal }))(), expired]);
  } catch (error) {
    if (error instanceof Known || error instanceof OutcomeUnknown) throw error;
    // The original message may hold private details, so it is dropped.
    throw new OutcomeUnknown(subject, "transport_failure");
  } finally {
    clearTimeout(timer);
    run?.removeEventListener("abort", stop);
  }
}

/** Part of one answer's text. The parts of an answer share a random `message` ID and count from zero. */
export type MessagePart = Readonly<{ message: string; index: number; text: string }>;
type Report = (part: MessagePart) => void;
/** What is reported of one tool call. Its events share a random `call` ID. What the tool got, returned or failed with is left out. */
export type ToolCallEvent = Readonly<{ call: string; tool: string; status: "started" | "completed" | "faulted" }>;
type ReportTool = (event: ToolCallEvent) => void;

/** Asks the model and reports the answer's text: as the host publishes it, or else all of it at the end. */
async function completeAloud(host: ModelHost, prompt: Json, options: ActionOptions, report: Report): Promise<unknown> {
  const message = randomUUID().replaceAll("-", "");
  let index = 0;
  let open = true;
  const publishText = (text: unknown) => {
    // A call that has ended, or that the run gave up, reports nothing more.
    if (!open || options.signal.aborted || typeof text !== "string") return;
    for (const part of text.match(MESSAGE_PARTS) ?? []) report({ message, index: index++, text: part });
  };
  try {
    const answer = await host.complete(prompt, { ...options, publishText });
    // As in core, text is visible before the answer is checked.
    if (index === 0) publishText(typeof answer === "object" && answer !== null ? Object.getOwnPropertyDescriptor(answer, "content")?.value : answer);
    return answer;
  } finally {
    open = false;
  }
}

async function ask(
  host: ModelHost, prompt: Json, run?: AbortSignal, report?: Report,
): Promise<Readonly<{ answer: Json; requests: readonly JsonObject[] }>> {
  const violation = profileViolation(prompt, MAX_DATA_BYTES);
  if (violation !== undefined) throw new PromptProfileError(violation);
  const response = await dispatch(host.abort, run, "model", ModelCallError, host.modelTimeoutMs, (options) => {
    const own = structuredClone(prompt);
    return report === undefined ? host.complete(own, options) : completeAloud(host, own, options, report);
  });
  try {
    host.admit(response);
    if (profileViolation(response, MAX_DATA_BYTES) !== undefined) throw new OutcomeUnknown("model", "invalid_response");
    const answer = structuredClone(response);
    return { answer, requests: toolRequests(answer) };
  } catch {
    throw new OutcomeUnknown("model", "invalid_response");
  }
}

/** One direct model call. A tool request in the answer is returned as data. */
export async function completeModel(host: ModelHost, prompt: Json, run?: AbortSignal, report?: Report): Promise<Json> {
  return (await ask(host, prompt, run, report)).answer;
}

/** Reports when a tool starts and how it ends. As in core, a call that the run stopped has no end. */
async function observeTool<T>(name: string, run: AbortSignal | undefined, report: ReportTool, act: () => Promise<T>): Promise<T> {
  const call = randomUUID().replaceAll("-", "");
  const end = (status: "completed" | "faulted") => { if (!run?.aborted) report({ call, tool: name, status }); };
  report({ call, tool: name, status: "started" });
  try {
    const result = await act();
    end("completed");
    return result;
  } catch (error) {
    end("faulted");
    throw error;
  }
}

async function invokeTool(host: ModelHost, name: string, request: Json, run?: AbortSignal, report?: ReportTool): Promise<Json> {
  const tool = host.tools.get(name);
  if (tool === undefined) throw new ToolCallError(`agent tool is not approved for managed function context: ${name}`);
  const act = () => dispatch(host.abort, run, "agent tool", ToolCallError, host.toolTimeoutMs,
    (options) => tool(structuredClone(request), options));
  assertRunning(run);
  const result = await (report === undefined ? act() : observeTool(name, run, report, act));
  if (result === undefined) return null;
  try {
    host.admit(result);
    return structuredClone(result);
  } catch {
    // The tool finished, so this is not an unknown outcome. As in core, the answer's other requests
    // still run and the next prompt is refused: NaN stands in for the value that cannot be sent.
    return Number.NaN;
  }
}

/** Core's agent loop: ask, run the requested tools in order, and ask again with their results. */
export async function runAgent(
  host: ModelHost, payload: Json, run?: AbortSignal, report?: Report, reportTool?: ReportTool,
): Promise<Json> {
  // The host's instruction and tool list replace any the workflow supplies.
  const prompt: JsonObject = {
    ...(isObject(payload) ? payload : { input: payload }), instruction: host.instruction, tools: [...host.tools.keys()],
  };
  const messages: Json[] = [{ role: "user", content: Object.hasOwn(prompt, "input") ? prompt.input : prompt }];
  let current = prompt;
  for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
    const { answer, requests } = await ask(host, current, run, report);
    if (requests.length === 0) return answer;
    messages.push({ role: "assistant", tool_calls: [...requests] });
    const results: Json[] = [];
    for (const request of requests) {
      const { name } = request;
      const result = await invokeTool(host, name as string, requestValue(request), run, reportTool);
      results.push({ name, result });
      messages.push({ role: "tool", name, content: result });
    }
    current = { ...prompt, messages, tool_results: results };
  }
  throw new ToolCallError("agent exceeded the maximum tool-call rounds");
}
