/**
 * One request to an MCP server over HTTP: core's finite client profile for protocol version 2026-07-28.
 *
 * There is no handshake, discovery, reconnection or repetition. Every answer that core cannot read is an
 * unknown outcome, because the server got the request. Only two answers are known failures that a
 * workflow may catch: a protocol error and a tool's own error.
 */
import { validateExpressionData, type Json } from "./expressions.js";
import {
  ask, HttpCallError, HttpDeadlineError, isObject, mediaType, requestHeaders, target, withinLimit, type Answer, type HttpHost, type JsonObject,
} from "./http-call.js";
import { parseJson } from "./json-text.js";
import { OutcomeUnknown } from "./model-call.js";

export const MCP_VERSION = "2026-07-28";
const CLIENT = { name: "open-workflow-agent", version: "0.2.0" };
const META = "io.modelcontextprotocol/";
const RESERVED_META = ["protocolVersion", "clientInfo", "clientCapabilities"].map((name) => META + name);
const ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/runtime";
const MAX_MESSAGE_BYTES = 1_048_576;
const MAX_EVENTS = 64;
const MAX_EVENT_ID = 256;
const TIMEOUT_UNITS = { days: 86_400_000, hours: 3_600_000, minutes: 60_000, seconds: 1000, milliseconds: 1 };
const TIMEOUT_SUFFIXES: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

const failure = (reason: string) => new HttpCallError("MCP call failed", { type: ERROR_TYPE, reason });
const uncertain = (reason: string) => new OutcomeUnknown("MCP call", reason, "MCP outcome remains unresolved");

/** Returns the known fields of a value, or throws `Mismatch`. */
type Shape = (value: Json) => Json;
type Fields = Readonly<Record<string, Shape>>;
class Mismatch extends Error {}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Mismatch();
}

const primitive = (accepts: (value: Json) => boolean): Shape => (value) => {
  check(accepts(value));
  return value;
};
const text = primitive((value) => typeof value === "string");
const flag = primitive((value) => typeof value === "boolean");
const whole = primitive((value) => Number.isInteger(value));
const anything = primitive(() => true);
const mapping = primitive(isObject);
const oneOf = (...values: readonly Json[]) => primitive((value) => values.includes(value));
const orNull = (shape: Shape): Shape => (value) => (value === null ? null : shape(value));
const listOf = (shape: Shape): Shape => (value) => {
  check(Array.isArray(value));
  return value.map(shape);
};

/** An object with these fields. Others are dropped, as the official Python client does. */
const record = (required: Fields, optional: Fields = {}): Shape => (value) => {
  check(isObject(value));
  check(Object.keys(required).every((name) => Object.hasOwn(value, name)));
  return Object.fromEntries(Object.entries({ ...required, ...optional })
    .filter(([name]) => Object.hasOwn(value, name)).map(([name, shape]) => [name, shape(value[name])]));
};
const nullable = (fields: Fields): Fields => Object.fromEntries(Object.entries(fields).map(([name, shape]) => [name, orNull(shape)]));

/** A JSON schema is passed on whole. */
const schema = (type: Shape): Shape => (value) => {
  check(isObject(value));
  type(value.type ?? null);
  orNull(text)(value.$schema ?? null);
  return value;
};

const meta: Fields = { _meta: mapping };
const icons: Fields = { icons: listOf(record({ src: text }, nullable({ mimeType: text, sizes: listOf(text), theme: oneOf("light", "dark") }))) };
const labels: Fields = { title: text, description: text };
const annotations: Fields = {
  annotations: record({}, nullable({
    audience: listOf(oneOf("user", "assistant")), lastModified: text,
    priority: primitive((value) => typeof value === "number" && value >= 0 && value <= 1),
  })),
};
const resource = record({ name: text, uri: text }, nullable({ ...meta, ...icons, ...labels, ...annotations, mimeType: text, size: whole }));
const template = record({ name: text, uriTemplate: text }, nullable({ ...meta, ...icons, ...labels, ...annotations, mimeType: text }));
const prompt = record({ name: text }, nullable({ ...meta, ...icons, ...labels, arguments: listOf(record({ name: text }, nullable({ ...labels, required: flag }))) }));
const tool = record({ name: text, inputSchema: schema(oneOf("object")) }, nullable({
  ...meta, ...icons, ...labels, outputSchema: schema(anything), execution: record({}, nullable({ taskSupport: oneOf("forbidden", "optional", "required") })),
  annotations: record({}, nullable({ title: text, readOnlyHint: flag, destructiveHint: flag, idempotentHint: flag, openWorldHint: flag })),
}));
const contents: Shape = (value) => {
  const kind = isObject(value) && typeof value.text === "string" ? "text" : "blob";
  return record({ uri: text, [kind]: text }, nullable({ ...meta, mimeType: text }))(value);
};
const media: Fields = { data: text, mimeType: text };
const kinds = new Map<Json, Shape>([
  ["text", record({ type: text, text }, nullable({ ...meta, ...annotations }))],
  ["image", record({ type: text, ...media }, nullable({ ...meta, ...annotations }))],
  ["audio", record({ type: text, ...media }, nullable({ ...meta, ...annotations }))],
  ["resource_link", record({ type: text, name: text, uri: text }, nullable({ ...meta, ...icons, ...labels, ...annotations, mimeType: text, size: whole }))],
  ["resource", record({ type: text, resource: contents }, nullable({ ...meta, ...annotations }))],
]);
const content: Shape = (value) => {
  const kind = isObject(value) ? kinds.get(value.type) : undefined;
  check(kind);
  return kind(value);
};

const cache: Fields = { ttlMs: primitive((value) => Number.isInteger(value) && (value as number) >= 0), cacheScope: oneOf("public", "private") };
const page = (name: string, item: Shape) => record({ resultType: text, ...cache, [name]: listOf(item) }, nullable({ ...meta, nextCursor: text }));
const cursor = record({}, nullable({ cursor: text }));
const named = (shape: Shape) => record({ name: text }, nullable({ arguments: shape }));

/** For every method the parameters it takes, the one that the `Mcp-Name` header repeats, and its result. */
const METHODS = new Map<Json, Readonly<{ parameters: Shape; name?: string; result: Shape; asks?: boolean }>>([
  ["tools/list", { parameters: cursor, result: page("tools", tool) }],
  ["prompts/list", { parameters: cursor, result: page("prompts", prompt) }],
  ["resources/list", { parameters: cursor, result: page("resources", resource) }],
  ["resources/templates/list", { parameters: cursor, result: page("resourceTemplates", template) }],
  ["tools/call", {
    parameters: named(mapping), name: "name", asks: true,
    result: record({ resultType: text, content: listOf(content) }, { ...nullable(meta), structuredContent: anything, isError: flag }),
  }],
  ["prompts/get", {
    parameters: named((value) => {
      check(isObject(value));
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, text(item)]));
    }),
    name: "name", asks: true,
    result: record({ resultType: text, messages: listOf(record({ role: oneOf("user", "assistant"), content })) }, nullable({ ...meta, description: text })),
  }],
  // Core does not insist on the cache fields here.
  ["resources/read", {
    parameters: record({ uri: text }), name: "uri", asks: true,
    result: record({ resultType: text, contents: listOf(contents) }, { ...nullable(meta), ...cache }),
  }],
]);

/** Text that does not survive in a header travels as Base64. */
function headerText(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value) && value === value.trim() && !/^=\?base64\?.*\?=$/.test(value)) return value;
  return `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** Milliseconds. As in core, text is a number with a unit and not an ISO 8601 duration. */
function timeoutOf(value: Json | undefined): number {
  if (value === undefined || value === null) return Infinity;
  let shown = String(value);
  let result: number;
  if (isObject(value)) {
    result = Object.entries(TIMEOUT_UNITS).reduce((sum, [unit, size]) => sum + Number(value[unit] ?? 0) * size, 0);
    shown = result === 0 ? "0.0" : String(result / 1000);
  } else if (typeof value === "number") {
    result = value * 1000;
  } else {
    const [, amount, unit = "s"] = /^([0-9]+(?:\.[0-9]+)?)\s*(ms|s|m|h)?$/.exec(shown.trim().toLowerCase()) ?? [];
    result = Number(amount) * TIMEOUT_SUFFIXES[unit];
  }
  if (!(result > 0)) throw new HttpCallError(`invalid protocol timeout: ${shown}`);
  return result;
}

function parametersOf(value: Json | undefined, shape: Shape): JsonObject {
  if (value === undefined || value === null) value = {};
  if (!isObject(value)) throw failure("invalid_parameters");
  const { _meta: extra = {}, ...rest } = value;
  if (!isObject(extra) || RESERVED_META.some((name) => Object.hasOwn(extra, name))) throw failure("reserved_metadata");
  if ("inputResponses" in rest || "requestState" in rest) throw failure("unsupported_interaction");
  // Only older protocol versions have this one.
  if ("task" in rest) throw failure("invalid_parameters");
  const token = extra.progressToken;
  if (token !== undefined && typeof token !== "string" && !Number.isInteger(token)) throw failure("invalid_parameters");
  try {
    const known = shape(rest) as JsonObject;
    return { ...Object.fromEntries(Object.entries(known).filter(([, item]) => item !== null)), _meta: extra };
  } catch (error) {
    throw error instanceof Mismatch ? failure("invalid_parameters") : error;
  }
}

/** The one message of a finite event stream. A second message, or an event of another kind, is refused. */
function messageOf(stream: string): string {
  const frames = stream.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n\n");
  check(frames.length <= MAX_EVENTS + 1 && frames.pop()!.trim() === "");
  const messages: string[] = [];
  for (const frame of frames) {
    const data: string[] = [];
    let event = "message";
    for (const line of frame.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const [, field, value] = /^([^:]*): ?(.*)$/s.exec(line) ?? [];
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else check(field === "id" && value.length <= MAX_EVENT_ID);
    }
    if (data.length === 0) continue;
    check(event === "message");
    messages.push(data.join("\n"));
  }
  check(messages.length === 1);
  return messages[0];
}

function bodyOf(answer: Answer): Json {
  try {
    const type = mediaType(answer);
    const received = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(answer.body);
    check(type === "application/json" || type === "text/event-stream");
    const body = parseJson(type === "application/json" ? received : messageOf(received));
    validateExpressionData(body);
    return body;
  } catch {
    throw uncertain("invalid_response");
  }
}

function resultOf(body: Json, id: string, shape: Shape, asks: boolean): Json {
  if (isObject(body) && body.jsonrpc === "2.0" && typeof body.method === "string" && !("id" in body)) throw uncertain("unsupported_interaction");
  if (!isObject(body) || body.jsonrpc !== "2.0" || body.id !== id || "result" in body === "error" in body) throw uncertain("invalid_response");
  const { error, result } = body;
  if (error !== undefined) {
    if (!isObject(error) || !Number.isInteger(error.code) || typeof error.message !== "string") throw uncertain("invalid_protocol_outcome");
    // The server's own text stays out of the workflow's error, as in core.
    throw failure("protocol_error");
  }
  if (!isObject(result)) throw uncertain("invalid_result");
  // A negative time to live means none.
  const received = typeof result.ttlMs === "number" && result.ttlMs < 0 ? { ...result, ttlMs: 0 } : result;
  let checked: JsonObject;
  try {
    checked = shape(received) as JsonObject;
  } catch (mismatch) {
    if (!(mismatch instanceof Mismatch)) throw mismatch;
    const wantsInput = asks && result.resultType === "input_required" && (typeof result.requestState === "string" || isObject(result.inputRequests));
    throw uncertain(wantsInput ? "unsupported_interaction" : "invalid_protocol_outcome");
  }
  // The tool ran and says that it failed.
  if (checked.isError === true) throw failure("tool_error");
  return checked;
}

/** One MCP call. `onSend` is called right before the request leaves. */
export async function callMcp(host: HttpHost, payload: Json, key: string, run: AbortSignal | undefined, onSend: () => void): Promise<Json> {
  const { transport, client = CLIENT, timeout, protocolVersion = MCP_VERSION, method = "tools/call", parameters } = isObject(payload) ? payload : {} as JsonObject;
  if (isObject(transport) && "options" in transport) throw failure("invalid_transport");
  if (!isObject(client) || Object.keys(client).some((name) => !Object.hasOwn(CLIENT, name))) throw failure("invalid_client");
  const timeoutMs = Math.min(host.timeoutMs, timeoutOf(timeout));
  if (protocolVersion !== MCP_VERSION) {
    throw new HttpCallError(`unsupported MCP protocol version: ${protocolVersion ?? "None"}; supported version is ${MCP_VERSION}`);
  }
  const operation = METHODS.get(method);
  if (operation === undefined) throw new HttpCallError(`unsupported MCP method: ${method}`);
  if (!isObject(transport) || Object.keys(transport).some((name) => name !== "http")) throw failure("invalid_transport");
  const { endpoint, headers = {} } = isObject(transport.http) ? transport.http : {} as JsonObject;
  const uri = isObject(endpoint) ? endpoint.uri : endpoint;
  if (typeof uri !== "string" || uri === "") throw new HttpCallError("mcp call requires transport.http.endpoint");
  const params = parametersOf(parameters, operation.parameters);
  if (typeof client.name !== "string" || typeof client.version !== "string") throw failure("invalid_client");
  const url = target(uri, host);
  if (!isObject(headers) || Object.values(headers).some((value) => typeof value !== "string")) throw failure("invalid_headers");

  const { _meta: extra, ...rest } = params;
  const body = Buffer.from(JSON.stringify({
    jsonrpc: "2.0", id: key, method,
    params: { ...rest, _meta: { ...(extra as JsonObject), [`${META}protocolVersion`]: MCP_VERSION, [`${META}clientInfo`]: client, [`${META}clientCapabilities`]: {} } },
  }), "utf8");
  if (body.length > MAX_MESSAGE_BYTES) throw failure("request_limit");
  const request = {
    method: "POST", url, body,
    headers: {
      ...requestHeaders(headers, body, key),
      accept: "application/json, text/event-stream", "content-type": "application/json",
      "mcp-protocol-version": MCP_VERSION, "mcp-method": method as string,
      ...(operation.name === undefined ? {} : { "mcp-name": headerText(params[operation.name] as string) }),
    },
  };
  let sent = false;
  try {
    const answer = await withinLimit({ ...host, timeoutMs }, run, (signal) => ask(host, request, signal, () => { sent = true; onSend(); }));
    return resultOf(bodyOf(answer), key, operation.result, operation.asks === true);
  } catch (error) {
    if (error instanceof HttpDeadlineError) throw sent ? uncertain("timeout") : failure("timeout");
    // What `ask` reports after sending, such as an error status, does not say what the server did.
    if (sent && error instanceof HttpCallError && error.details.type !== ERROR_TYPE) throw uncertain("transport_failure");
    throw error;
  }
}
