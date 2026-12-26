/**
 * One request to an A2A 1.0 agent with JSON-RPC over HTTP: core's finite client profile.
 *
 * If the workflow names an agent card, the card is read first and says where the agent is. Reading it
 * changes nothing. After the request itself is sent, only the agent's own error is a known failure.
 */
import { createHash } from "node:crypto";

import { agentCard, checkMessage, identifier, InvalidMessage, normalized, oneResult, task, taskList } from "./a2a-types.js";
import { validateExpressionData, type Json } from "./expressions.js";
import {
  ask, HttpCallError, HttpDeadlineError, isObject, mediaType, requestHeaders, target, withinLimit, type Answer, type HttpHost, type JsonObject,
} from "./http-call.js";
import { eventData, parseJson } from "./json-text.js";
import { OutcomeUnknown } from "./model-call.js";

const VERSION = "1.0";
const JSON_TYPE = "application/json";
const EVENT_STREAM = "text/event-stream";
const ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/runtime";
const MAX_MESSAGE_BYTES = 1_048_576;
const URL_NAMESPACE = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");
const LAST_STATES = ["COMPLETED", "FAILED", "CANCELED", "REJECTED", "INPUT_REQUIRED", "AUTH_REQUIRED"].map((state) => `TASK_STATE_${state}`);

type Method = Readonly<{ name: string; request: string; result: (value: Json) => JsonObject; sends?: boolean; streams?: boolean; onTask?: boolean }>;
const update = (value: Json) => oneResult("StreamResponse", value);
/** The workflow language's names of the methods, and what each takes and returns. */
const METHODS = new Map<Json | undefined, Method>([
  ["message/send", { name: "SendMessage", request: "SendMessageRequest", result: (value) => oneResult("SendMessageResponse", value), sends: true }],
  ["message/stream", { name: "SendStreamingMessage", request: "SendMessageRequest", result: update, sends: true, streams: true }],
  ["tasks/get", { name: "GetTask", request: "GetTaskRequest", result: task, onTask: true }],
  ["tasks/list", { name: "ListTasks", request: "ListTasksRequest", result: taskList }],
  ["tasks/cancel", { name: "CancelTask", request: "CancelTaskRequest", result: task, onTask: true }],
  ["tasks/resubscribe", { name: "SubscribeToTask", request: "SubscribeToTaskRequest", result: update, streams: true, onTask: true }],
  ["agent/getAuthenticatedExtendedCard", { name: "GetExtendedAgentCard", request: "GetExtendedAgentCardRequest", result: agentCard }],
]);

/** The names of the protocol itself, which core's agent tools use, with the ones that a workflow uses. */
export const A2A_METHODS: ReadonlyMap<Json, string> = new Map([...METHODS].map(([own, { name }]) => [name, own as string]));

const failure = (reason: string) => new HttpCallError("A2A call failed", { type: ERROR_TYPE, reason });
const uncertain = (reason: string) => new OutcomeUnknown("A2A call", reason, "A2A outcome remains unresolved");

/** Reports a message that is not valid as a known failure: it was not sent. */
function valid<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw error instanceof InvalidMessage ? failure(error.reason) : error;
  }
}

function decoded(text: string): Json {
  const value = parseJson(text);
  validateExpressionData(value);
  return value;
}

const textOf = (answer: Answer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(answer.body);

/** The same message for every attempt to send it, so that the agent can recognize it. */
function messageId(key: string): string {
  const hash = createHash("sha1").update(URL_NAMESPACE).update(`owa/a2a-message/v1:${key}`).digest().subarray(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  return hash.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

/** The agent's address in its card. */
async function discovered(host: HttpHost, resource: Json, signal: AbortSignal): Promise<string> {
  const uri = isObject(resource) ? resource.endpoint : undefined;
  if (typeof uri !== "string") throw failure("invalid_card_resource");
  let answer: Answer;
  try {
    answer = await ask(host, { method: "GET", url: target(uri, host), headers: { ...requestHeaders(undefined), accept: JSON_TYPE } }, signal);
  } catch (error) {
    throw error instanceof HttpCallError ? failure("card_fetch_failed") : error;
  }
  let card: JsonObject;
  try {
    if (mediaType(answer) !== JSON_TYPE) throw failure("invalid_card");
    card = agentCard(decoded(textOf(answer)));
  } catch {
    throw failure("invalid_card");
  }
  const { capabilities = {}, supportedInterfaces } = card as { capabilities?: JsonObject; supportedInterfaces: JsonObject[] };
  if ((capabilities.extensions as JsonObject[] | undefined ?? []).some(({ required }) => required)) throw failure("unsupported_extension");
  const found = supportedInterfaces.find(({ protocolBinding, protocolVersion, tenant }) => protocolBinding === "JSONRPC" && protocolVersion === VERSION && !tenant);
  if (found === undefined) throw failure("unsupported_interface");
  return found.url as string;
}

function parametersOf(value: Json | undefined, method: Method, key: string): JsonObject {
  const given: Json = value ?? {};
  if (!isObject(given)) throw failure("invalid_parameters");
  const { skillId: skill = null, ...rest } = given;
  if (!method.sends && "skillId" in given) throw failure("invalid_parameters");
  if (method.sends) {
    if (!isObject(rest.message)) throw failure("invalid_parameters");
    const { role = "user", ...message } = rest.message;
    if (!("messageId" in message)) message.messageId = messageId(key);
    if (skill !== null) {
      const { metadata = {} } = message;
      if (!isObject(metadata) || ("skillId" in metadata && metadata.skillId !== skill)) throw failure("invalid_parameters");
      message.metadata = { ...metadata, skillId: skill };
    }
    rest.message = { ...message, role: role === "user" ? "ROLE_USER" : role };
    const { configuration = {} } = rest;
    valid(() => checkMessage(rest.message));
    if (role === "ROLE_AGENT") throw failure("invalid_role");
    if (!isObject(configuration)) throw failure("invalid_parameters");
    if ((configuration.taskPushNotificationConfig ?? null) !== null) throw failure("unsupported_push");
    if ("returnImmediately" in configuration && typeof configuration.returnImmediately !== "boolean") throw failure("invalid_parameters");
  }
  if (method.onTask) valid(() => identifier(rest.id));
  for (const name of ["pageSize", "historyLength"]) {
    const count = rest[name];
    if (name in rest && !(Number.isInteger(count) && (count as number) >= 0 && (count as number) <= 1000)) throw failure("invalid_parameters");
  }
  if (rest.tenant) throw failure("unsupported_tenant");
  return valid(() => normalized(method.request, rest));
}

function rpcResult(value: Json, key: string): Json {
  if (!isObject(value) || value.jsonrpc !== "2.0" || value.id !== key || "result" in value === "error" in value
    || Object.keys(value).some((name) => !["jsonrpc", "id", "result", "error"].includes(name))) throw uncertain("invalid_response");
  if (!("error" in value)) return value.result;
  const { error } = value;
  const { data = [] } = isObject(error) ? error : {} as JsonObject;
  if (!isObject(error) || Object.keys(error).some((name) => !["code", "message", "data"].includes(name)) || !Number.isInteger(error.code)
    || typeof error.message !== "string" || !Array.isArray(data) || !data.every((detail) => isObject(detail) && typeof detail["@type"] === "string")) {
    throw uncertain("invalid_response");
  }
  throw new HttpCallError("A2A server returned an error", { reason: "protocol_error", code: error.code, type: ERROR_TYPE });
}

/** The one task, message or update in a result. */
function itemOf(result: JsonObject): { kind: string; item: JsonObject; taskId?: Json; contextId?: Json } {
  const [kind] = ["task", "message", "statusUpdate", "artifactUpdate"].filter((name) => name in result);
  const item = result[kind] as JsonObject;
  return { kind, item, taskId: kind === "task" ? item.id : item.taskId, contextId: item.contextId };
}

/** An answer about another task or conversation than the one asked for is refused. */
function sameIdentity(result: JsonObject, method: Method, params: JsonObject): void {
  const message = (method.sends ? params.message : {}) as JsonObject;
  const wantedTask = method.onTask ? params.id : message.taskId;
  if (wantedTask === undefined && message.contextId === undefined) return;
  const { taskId, contextId } = method.onTask && !method.streams ? { taskId: result.id } as { taskId: Json; contextId?: Json } : itemOf(result);
  if ((wantedTask !== undefined && taskId !== wantedTask) || (message.contextId !== undefined && contextId !== message.contextId)) {
    throw uncertain("response_identity_changed");
  }
}

function resultOf(value: Json, key: string, method: Method, params: JsonObject): JsonObject {
  const received = rpcResult(value, key);
  let result: JsonObject;
  try {
    result = method.result(received);
  } catch (error) {
    throw error instanceof InvalidMessage ? uncertain("invalid_result") : error;
  }
  sameIdentity(result, method, params);
  return result;
}

/** A whole stream: one message, or a task and its updates until it ends or waits for someone. */
function streamed(text: string, key: string, method: Method, params: JsonObject): JsonObject[] {
  const results: JsonObject[] = [];
  let identity: string | undefined;
  let finished = false;
  const read = (data: string) => {
    try {
      return decoded(data);
    } catch {
      throw uncertain("invalid_stream");
    }
  };
  try {
    for (const data of eventData(text)) {
      if (finished) throw uncertain("invalid_stream");
      const result = resultOf(read(data), key, method, params);
      const { kind, item, taskId, contextId } = itemOf(result);
      if (kind === "message") {
        if (results.length > 0) throw uncertain("invalid_stream");
        finished = true;
      } else {
        const current = JSON.stringify([taskId, contextId]);
        if (identity !== undefined && current !== identity) throw uncertain("invalid_stream_identity");
        if (results.length === 0 && kind !== "task") throw uncertain("invalid_stream");
        identity = current;
        if (kind !== "artifactUpdate") finished = LAST_STATES.includes((item.status as JsonObject).state as string);
      }
      results.push(result);
    }
  } catch (error) {
    throw error instanceof SyntaxError ? uncertain("invalid_stream") : error;
  }
  if (!finished) throw uncertain("incomplete_stream");
  return results;
}

function read(answer: Answer, key: string, method: Method, params: JsonObject): Json {
  const type = mediaType(answer);
  try {
    if (!method.streams) {
      if (type !== JSON_TYPE) throw uncertain("invalid_response_type");
      return resultOf(decoded(textOf(answer)), key, method, params);
    }
    // An agent may refuse to open a stream with an ordinary JSON error.
    if (type === JSON_TYPE) rpcResult(decoded(textOf(answer)), key);
    if (type !== EVENT_STREAM) throw uncertain("invalid_stream_type");
    return streamed(textOf(answer), key, method, params);
  } catch (error) {
    throw error instanceof OutcomeUnknown || error instanceof HttpCallError ? error : uncertain("invalid_response");
  }
}

/** One A2A call. `onSend` is called right before the request to the agent leaves. */
export async function callA2a(host: HttpHost, payload: Json, key: string, run: AbortSignal | undefined, onSend: () => void): Promise<Json> {
  const { agentCard: resource, server, method: name, parameters } = isObject(payload) ? payload : {} as JsonObject;
  let stage = (resource === undefined ? "request" : "card") as "card" | "request" | "sent";
  const exchange = async (signal: AbortSignal): Promise<Json> => {
    const endpoint = resource === undefined ? isObject(server) ? server.uri : server : await discovered(host, resource, signal);
    stage = "request";
    const method = METHODS.get(name);
    if (method === undefined) throw new HttpCallError("unsupported A2A method", { supported: [...METHODS.values()].map((known) => known.name).sort() });
    if (typeof endpoint !== "string" || endpoint === "") throw new HttpCallError("a2a call requires server endpoint");
    const params = parametersOf(parameters, method, key);
    const url = target(endpoint, host);
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: key, method: method.name, params }), "utf8");
    if (body.length > MAX_MESSAGE_BYTES) throw failure("request_limit");
    const headers = { ...requestHeaders(undefined, body, key), "a2a-version": VERSION, accept: method.streams ? EVENT_STREAM : JSON_TYPE };
    return read(await ask(host, { method: "POST", url, headers, body }, signal, () => { stage = "sent"; onSend(); }), key, method, params);
  };
  try {
    return await withinLimit(host, run, exchange);
  } catch (error) {
    if (error instanceof HttpDeadlineError) throw stage === "sent" ? uncertain("timeout") : failure(stage === "card" ? "card_fetch_failed" : "timeout");
    // What `ask` reports after sending, such as an error status, does not say what the agent did.
    if (stage === "sent" && error instanceof HttpCallError && error.details.type !== ERROR_TYPE) throw uncertain("transport_failure");
    throw error;
  }
}
