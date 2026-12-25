/**
 * One operation of an OpenAPI description: core's finite profile `owa/openapi-operation/v1`.
 *
 * A call reads the description and then makes the request it defines, both within the host's HTTP
 * policy and one time limit. Everything outside the profile is refused before that request is made:
 * request bodies, references to other documents, other parameter styles, schema keywords and media
 * types. This component holds no credentials, so an operation that needs one is refused too.
 */
import { isAlias, isScalar, parseDocument, visit } from "yaml";

import { admitDataSchema, byCodePoint, DataSchemaError, firstViolation, resolve } from "./data-schema.js";
import type { Json } from "./expressions.js";
import {
  ask, HttpCallError, isObject, OWN_HEADERS, percentEncoded, requestHeaders, resultOf, scalarText, setQuery, target, withinLimit,
  type Answer, type HttpHost, type HttpRequest, type JsonObject,
} from "./http-call.js";
import { OutcomeUnknown } from "./model-call.js";

type Parameter = Readonly<{ name: string; in: string; required: boolean; explode: boolean; schema: Json }>;
type Media = ReadonlyMap<string, Json | undefined>;
type Operation = Readonly<{
  method: string; endpoint: string; parameters: readonly Parameter[]; needsCredentials: boolean; responses: ReadonlyMap<string, Media>;
}>;

const VERSIONS = ["3.0.3", "3.2.0"];
const MAX_NODES = 10_000;
const MAX_DEPTH = 32;
const MAX_REFERENCES = 32;
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const DOCUMENT_TYPES = ["application/json", "application/yaml", "text/yaml", "application/x-yaml"];
const RESPONSE_TYPES = ["application/json", "text/plain", "application/octet-stream"];
const NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const REFUSED_HEADERS = new Set([
  ...OWN_HEADERS, "accept", "authorization", "content-type", "cookie", "http2-settings", "proxy-authorization", "proxy-connection",
]);
const SCHEMA_KEYS = new Set([
  "title", "description", "default", "deprecated", "readOnly", "writeOnly", "example", "examples", "type", "enum", "const", "minimum", "maximum",
  "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems", "uniqueItems", "items", "properties",
  "required", "additionalProperties", "minProperties", "maxProperties", "nullable",
]);

const failure = (reason: string) => new HttpCallError("OpenAPI operation is unavailable or invalid", { reason });
/** The request was made, so the operation may have happened. Nothing may repeat it. */
const uncertain = (reason: string) => new OutcomeUnknown("OpenAPI operation", reason, "OpenAPI operation outcome is uncertain");

function need(condition: unknown, reason: string): asserts condition {
  if (!condition) throw failure(reason);
}

const own = (fields: JsonObject, name: string): Json | undefined => (Object.hasOwn(fields, name) ? fields[name] : undefined);
const mediaType = (answer: Answer) => (answer.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();

/** Core's bounds for a description, for the parameters and for a response that is checked. */
function finite(value: Json): void {
  let nodes = 0;
  const walk = (item: Json, depth: number): void => {
    need(++nodes <= MAX_NODES && depth <= MAX_DEPTH, "document_bound");
    if (typeof item === "number") need(Number.isFinite(item) && (!Number.isInteger(item) || Number.isSafeInteger(item)), "invalid_finite_value");
    else if (typeof item === "object" && item !== null) for (const child of Object.values(item)) walk(child, depth + 1);
  };
  walk(value, 0);
}

/** `JSON.parse` keeps the last of two equal keys without a word. Here they are an error. */
function parseJson(text: string): Json {
  const value = JSON.parse(text) as Json;
  const open: (Set<string> | undefined)[] = [];
  for (const [token, content, colon] of text.matchAll(/("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?|[{}[\]]/g)) {
    if (token === "{") open.push(new Set());
    else if (token === "[") open.push(undefined);
    else if (token === "}" || token === "]") open.pop();
    else if (colon !== undefined) {
      const name = JSON.parse(content) as string;
      const names = open.at(-1)!;
      need(!names.has(name), "duplicate_or_nonstring_key");
      names.add(name);
    }
  }
  return value;
}

/** Only what every YAML version reads in the same way: no anchors, aliases, tags or, for example, `yes`. */
function parseYaml(text: string): Json {
  const [value, older] = (["1.2", "1.1"] as const).map((version) => {
    const document = parseDocument(text, { version });
    need(document.errors.length === 0, "invalid_document");
    visit(document, {
      Pair(_, { key }) { need(isScalar(key) && typeof key.value === "string", "duplicate_or_nonstring_key"); },
      Node(_, node) {
        need(!isAlias(node) && node.anchor === undefined && node.tag === undefined, "unsupported_yaml");
        // JSON has no text for these numbers, so the comparison below would not see them.
        need(!isScalar(node) || typeof node.value !== "number" || Number.isFinite(node.value), "invalid_finite_value");
      },
    });
    return JSON.stringify(document.toJS());
  });
  need(value !== undefined && value === older, "unsupported_yaml");
  return JSON.parse(value) as Json;
}

function parseDescription(raw: Buffer): JsonObject {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  const document = /^\s*[{[]/.test(text) ? parseJson(text) : parseYaml(text);
  finite(document);
  need(isObject(document) && VERSIONS.includes(document.openapi as string) && isObject(document.paths), "unsupported_version_or_paths");
  const { info } = document;
  need(isObject(info) && [info.title, info.version].every((text) => typeof text === "string" && text !== ""), "invalid_document");
  return document;
}

/** A URL would drop these segments, and then name another path than the one that was checked. */
function rejectDots(uri: string): void {
  const path = /^(?:[a-z][a-z0-9+.-]*:)?(?:\/\/[^/?#]*)?([^?#]*)/i.exec(uri)![1];
  need(!path.split("/").some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment)), "normalization_changing_path");
}

function checkedUri(uri: Json | undefined): string {
  need(typeof uri === "string" && uri.length <= 4096 && !/[\u0000-\u0020\u007f\\]/.test(uri), "invalid_endpoint");
  rejectDots(uri);
  const url = /^https?:\/\/[^/?#]/i.test(uri) ? URL.parse(uri) : null;
  need(url !== null && url.username === "" && url.password === "" && url.hash === "" && url.port !== "0", "invalid_endpoint");
  return uri;
}

/** Resolves a relative reference as text, because a `URL` would escape the `{name}` parts. */
function join(base: string, reference: string): string {
  const [, scheme, authority, path] = /^(https?:)(\/\/[^/?#]*)([^?#]*)/i.exec(base)!;
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) return reference;
  if (reference.startsWith("//")) return scheme + reference;
  if (reference.startsWith("/")) return scheme + authority + reference;
  if (reference === "") return base;
  if (reference.startsWith("?") || reference.startsWith("#")) return scheme + authority + path + reference;
  const segments = `${path.slice(0, path.lastIndexOf("/") + 1) || "/"}${reference}`.split("/");
  return `${scheme}${authority}/${segments.filter((segment, index) => segment !== "" || index === segments.length - 1).join("/")}`;
}

/** Follows references within the description, up to a number for the whole operation. */
class References {
  private count = 0;

  constructor(private readonly document: JsonObject) {}

  object(value: Json | undefined, seen: readonly string[] = []): JsonObject {
    need(isObject(value), "invalid_reference_target");
    const reference = value.$ref;
    if (reference === undefined || reference === null) return value;
    need(typeof reference === "string" && reference.startsWith("#/"), "external_reference_disabled");
    need(Object.keys(value).every((key) => ["$ref", "summary", "description"].includes(key)) && !seen.includes(reference), "unsupported_reference");
    need(++this.count <= MAX_REFERENCES, "reference_bound");
    // A `~` must be written as `~0`.
    need(!/(?:~|%7e)(?![01])/i.test(reference), "invalid_reference_target");
    return this.object(resolve(this.document, reference), [...seen, reference]);
  }

  /** The schema as JSON Schema 2020-12, without references. */
  schema(value: Json, seen: readonly string[] = [], depth = 0): Json {
    const old = this.document.openapi === "3.0.3";
    if (typeof value === "boolean" && !old) return value;
    need(depth <= MAX_DEPTH && isObject(value), "unsupported_schema");
    const reference = value.$ref;
    if (reference !== undefined && reference !== null) {
      need(!seen.includes(reference as string), "recursive_schema_unsupported");
      return this.schema(this.object(value), [...seen, reference as string], depth + 1);
    }
    need(Object.keys(value).every((key) => SCHEMA_KEYS.has(key)), "unsupported_schema");
    need(!old || (value.const === undefined && !Array.isArray(value.type)), "unsupported_schema");
    const { example: _, nullable, ...schema } = value;
    if (nullable !== undefined) {
      need(old && typeof nullable === "boolean" && typeof schema.type === "string", "unsupported_schema");
      if (nullable) schema.type = [schema.type, "null"];
    }
    if (old) {
      for (const [key, bound] of [["exclusiveMinimum", "minimum"], ["exclusiveMaximum", "maximum"]]) {
        const exclusive = schema[key];
        if (exclusive === undefined) continue;
        need(typeof exclusive === "boolean" && (!exclusive || schema[bound] !== undefined), "unsupported_schema");
        delete schema[key];
        if (exclusive) schema[key] = schema[bound];
      }
    }
    for (const key of ["items", "additionalProperties"]) if (isObject(schema[key])) schema[key] = this.schema(schema[key], seen, depth + 1);
    if (schema.properties !== undefined) {
      need(isObject(schema.properties), "unsupported_schema");
      schema.properties = Object.fromEntries(Object.entries(schema.properties).map(([name, item]) => [name, this.schema(item, seen, depth + 1)]));
    }
    try {
      admitDataSchema(schema);
    } catch (error) {
      if (!(error instanceof DataSchemaError)) throw error;
      throw failure("invalid_schema");
    }
    return schema;
  }
}

/** Core uses the first server of the operation, else of its path, else of the document. */
function serverOf(document: JsonObject, path: JsonObject, operation: JsonObject, base: string): string {
  const { servers }: JsonObject = [operation, path, document].find((owner) => owner.servers !== undefined) ?? { servers: [{ url: "/" }] };
  need(Array.isArray(servers) && isObject(servers[0]), "invalid_server");
  const { url, variables = {} } = servers[0];
  need(typeof url === "string" && isObject(variables) && Object.keys(variables).length <= 32, "invalid_server");
  const filled = url.replace(/\{([^{}]+)\}/g, (_, name: string) => {
    const variable = own(variables, name);
    need(isObject(variable) && typeof variable.default === "string", "invalid_server_variable");
    const { default: value, enum: allowed } = variable;
    need(allowed === undefined || (Array.isArray(allowed) && allowed.includes(value)), "invalid_server_variable");
    need(!/[{}?#\u0000-\u0020]/.test(value as string), "invalid_server_variable");
    return value as string;
  });
  need(!/[{}]/.test(filled), "invalid_server_variable");
  rejectDots(filled);
  const endpoint = checkedUri(join(base, filled));
  need(!endpoint.includes("?"), "invalid_server");
  return endpoint.replace(/\/+$/, "");
}

function parametersOf(references: References, path: JsonObject, operation: JsonObject): Parameter[] {
  const merged = new Map<string, Parameter>();
  for (const { parameters = [] } of [path, operation]) {
    need(Array.isArray(parameters) && parameters.length <= 64, "invalid_parameters");
    const unique = new Set<string>();
    for (const raw of parameters) {
      const value = references.object(raw);
      const { name, in: place } = value;
      need(typeof name === "string" && name !== "" && ["path", "query", "header", "cookie"].includes(place as string), "unsupported_parameter");
      const key = `${place as string} ${name}`;
      need(!unique.has(key), "duplicate_parameter");
      unique.add(key);
      need(!value.allowReserved && !value.allowEmptyValue && value.content === undefined, "unsupported_parameter");
      const usual = place === "path" || place === "header" ? "simple" : "form";
      const { style = usual, explode = usual === "form", required = false } = value;
      need(style === usual && typeof explode === "boolean" && typeof required === "boolean", "unsupported_parameter_style");
      need(place !== "path" || required, "invalid_path_parameter");
      need(place !== "header" || (NAME.test(name) && !REFUSED_HEADERS.has(name.toLowerCase())), "unsupported_header_parameter");
      need(place !== "cookie" || NAME.test(name), "unsupported_cookie_parameter");
      merged.set(key, { name, in: place as string, required, explode, schema: references.schema(value.schema ?? {}) });
    }
  }
  const result = [...merged.values()];
  // A workflow gives values by name only.
  for (const names of [result.map(({ name }) => name), result.filter((item) => item.in === "header").map(({ name }) => name.toLowerCase())]) {
    need(new Set(names).size === names.length, "ambiguous_parameter_name");
  }
  return result;
}

/** Whether every way to be allowed to call the operation needs a credential. */
function securityOf(references: References, document: JsonObject, operation: JsonObject): boolean {
  const { security: requirements } = [operation, document].find((owner) => owner.security !== undefined) ?? { security: [] };
  const reason = "unsupported_security";
  need(Array.isArray(requirements) && requirements.length <= 8, reason);
  const { components = {} } = document;
  need(isObject(components), reason);
  const { securitySchemes: schemes = {} } = components;
  need(isObject(schemes), reason);
  for (const requirement of requirements) {
    need(isObject(requirement) && Object.keys(requirement).length <= 8, reason);
    for (const [name, scopes] of Object.entries(requirement)) {
      need(Array.isArray(scopes) && scopes.every((scope) => typeof scope === "string") && Object.hasOwn(schemes, name), reason);
      const scheme = references.object(schemes[name]);
      need(scheme.type === "oauth2" || scopes.length === 0, reason);
      if (scheme.type === "http") need(String(scheme.scheme).toLowerCase() === "bearer", reason);
      else if (scheme.type === "apiKey") need(scheme.in === "header" && typeof scheme.name === "string" && NAME.test(scheme.name), reason);
      else if (scheme.type === "mutualTLS") need(document.openapi === "3.2.0", reason);
      else {
        need(scheme.type === "oauth2" && isObject(scheme.flows) && Object.keys(scheme.flows).join() === "clientCredentials", reason);
        const flow = scheme.flows.clientCredentials;
        need(isObject(flow), reason);
        checkedUri(flow.tokenUrl);
        const known = flow.scopes;
        need(isObject(known) && scopes.every((scope) => Object.hasOwn(known, scope as string)), reason);
      }
    }
  }
  return requirements.length > 0 && !requirements.some((requirement) => Object.keys(requirement as JsonObject).length === 0);
}

function responsesOf(references: References, { responses }: JsonObject): Map<string, Media> {
  const reason = "invalid_response_definition";
  need(isObject(responses) && Object.keys(responses).length > 0 && Object.keys(responses).length <= 32, reason);
  return new Map(Object.entries(responses).map(([status, raw]) => {
    need(status === "default" || /^[1-5](?:[0-9]{2}|XX)$/.test(status), reason);
    const { description, content = {} } = references.object(raw);
    need(typeof description === "string" && isObject(content) && Object.keys(content).length <= 8, reason);
    return [status, new Map(Object.entries(content).map(([type, definition]) => {
      need(isObject(definition) && definition.encoding === undefined && definition.itemSchema === undefined && RESPONSE_TYPES.includes(type), "unsupported_response_codec");
      need(definition.schema === undefined || type === "application/json", "unsupported_response_codec");
      return [type, definition.schema === undefined ? undefined : references.schema(definition.schema)];
    }))];
  }));
}

function selectOperation(document: JsonObject, uri: string, operationId: string): Operation {
  const references = new References(document);
  const operations = new Map<string, { path: string; method: string; item: JsonObject; operation: JsonObject }>();
  for (const [path, raw] of Object.entries(document.paths as JsonObject).sort(([left], [right]) => byCodePoint(left, right))) {
    need(/^\/[^?#]*$/.test(path), "invalid_path");
    const item = references.object(raw);
    for (const method of METHODS) {
      const operation = item[method];
      if (operation === undefined) continue;
      need(isObject(operation), "invalid_operation");
      const name = operation.operationId ?? undefined;
      if (name === undefined) continue;
      need(typeof name === "string" && name !== "" && !operations.has(name), "duplicate_operation_id");
      operations.set(name, { path, method, item, operation });
    }
  }
  const selected = operations.get(operationId);
  need(selected !== undefined, "operation_not_found");
  const { path, method, item, operation } = selected;
  need(operation.requestBody === undefined, "request_body_mapping_unqualified");
  let base = uri;
  const self = document.$self;
  if (self !== undefined) {
    need(document.openapi === "3.2.0" && typeof self === "string", "unsupported_base_uri");
    rejectDots(self);
    base = checkedUri(join(base, self));
  }
  const server = serverOf(document, item, operation, base);
  const parameters = parametersOf(references, item, operation);
  const names = new Set([...path.matchAll(/\{([^{}]+)\}/g)].map(([, name]) => name));
  need(!/[{}]/.test(path.replace(/\{[^{}]+\}/g, "")), "invalid_path");
  const declared = parameters.filter((parameter) => parameter.in === "path");
  need(declared.length === names.size && declared.every(({ name }) => names.has(name)), "invalid_path_parameter");
  const needsCredentials = securityOf(references, document, operation);
  const responses = responsesOf(references, operation);
  return { method: method.toUpperCase(), endpoint: checkedUri(server + path), parameters, needsCredentials, responses };
}

function scalar(value: Json): string {
  need(typeof value !== "object" || value === null, "unsupported_parameter_value");
  return scalarText(value);
}

function requestFor(operation: Operation, given: Json, host: HttpHost, key: string, redirect: boolean): HttpRequest {
  need(isObject(given), "invalid_parameters");
  finite(given);
  need(Object.keys(given).every((name) => operation.parameters.some((parameter) => parameter.name === name)), "unknown_parameter");
  let { endpoint } = operation;
  const query: [string, string][] = [];
  const headers: JsonObject = {};
  const cookies: string[] = [];
  for (const { name, in: place, required, explode, schema } of operation.parameters) {
    const value = own(given, name);
    if (value === undefined) {
      need(!required, "required_parameter_missing");
      continue;
    }
    need(firstViolation(schema, value) === undefined, "parameter_schema_failed");
    const fields = isObject(value) ? Object.entries(value).map(([field, item]) => [field, scalar(item)] as [string, string]) : undefined;
    const parts = fields?.flat() ?? (Array.isArray(value) ? value.map(scalar) : [scalar(value)]);
    if (place === "path") {
      const text = fields !== undefined && explode ? fields.map((pair) => pair.map(percentEncoded).join("=")) : parts.map(percentEncoded);
      endpoint = endpoint.replaceAll(`{${name}}`, () => text.join(","));
    } else if (place === "query") {
      if (explode && fields !== undefined) query.push(...fields);
      else if (explode && Array.isArray(value)) query.push(...parts.map((part) => [name, part] as [string, string]));
      else query.push([name, parts.join(",")]);
    } else if (place === "header") {
      const text = (fields !== undefined && explode ? fields.map((pair) => pair.join("=")) : parts).join(",");
      need(/^[\u0020-\u007e]*$/.test(text), "invalid_header_value");
      headers[name] = text;
    } else {
      need(typeof value !== "object" || value === null, "cookie_collection_unqualified");
      cookies.push(`${name}=${percentEncoded(parts[0])}`);
    }
  }
  if (cookies.length > 0) headers.cookie = cookies.join("; ");
  const checked = checkedUri(endpoint);
  need(!operation.needsCredentials, "credential_required");
  const url = target(checked, host);
  setQuery(url, query);
  return { method: operation.method, url, headers: requestHeaders(headers, undefined, key), redirect };
}

/** A response that differs from the description leaves open what happened. */
function checkResponse(answer: Answer, responses: Operation["responses"]): void {
  const media = responses.get(String(answer.status)) ?? responses.get(`${Math.floor(answer.status / 100)}XX`) ?? responses.get("default");
  if (media === undefined || media.size === 0) return;
  const type = mediaType(answer);
  if (!media.has(type)) throw uncertain("undeclared_response_media");
  const schema = media.get(type);
  if (schema === undefined) return;
  try {
    const body = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(answer.body));
    finite(body);
    if (firstViolation(schema, body) === undefined) return;
  } catch {
    // Not JSON, or outside the bounds.
  }
  throw uncertain("response_schema_failed");
}

async function readDescription(host: HttpHost, uri: string, signal: AbortSignal): Promise<JsonObject> {
  const headers = requestHeaders({ accept: "application/json, application/yaml" });
  const answer = await ask(host, { method: "GET", url: target(uri, host), headers }, signal);
  need(DOCUMENT_TYPES.includes(mediaType(answer)), "invalid_document_content_type");
  return parseDescription(answer.body);
}

/**
 * Calls the operation. `onSend` is called when its request is about to leave: from then on the
 * operation may have happened, and a failure without a status is an unknown outcome.
 */
export async function callOpenApi(host: HttpHost, payload: Json, key: string, run: AbortSignal | undefined, onSend: () => void): Promise<Json> {
  const { document, operationId, parameters, output = "content", redirect = false } = isObject(payload) ? payload : {} as JsonObject;
  if (typeof operationId !== "string" || operationId === "" || [...operationId].length > 256) {
    throw new HttpCallError("OpenAPI operation requires a bounded operationId");
  }
  let uri: string;
  try {
    uri = checkedUri(isObject(document) ? document.endpoint : undefined);
  } catch {
    throw failure("invalid_description_resource");
  }
  let reached: "description" | "operation" | "sent" = "description";
  try {
    return await withinLimit(host, run, async (signal) => {
      const description = await readDescription(host, uri, signal);
      reached = "operation";
      const operation = selectOperation(description, uri, operationId);
      const request = requestFor(operation, parameters ?? {}, host, key, redirect === true);
      const answer = await ask(host, request, signal, () => { reached = "sent"; onSend(); });
      checkResponse(answer, operation.responses);
      return resultOf(answer, output, request);
    });
  } catch (error) {
    const stage = reached as "description" | "operation" | "sent"; // The compiler does not see the callback's change.
    if (stage === "description") throw failure("description_fetch_failed");
    // A parameter has too much to check, or is not valid Unicode.
    if (stage === "operation" && (error instanceof DataSchemaError || error instanceof URIError)) throw failure("invalid_parameters");
    if (stage === "sent" && error instanceof HttpCallError && error.details.status === undefined) throw uncertain("transport_or_response_failure");
    throw error;
  }
}
