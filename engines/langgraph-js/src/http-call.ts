import { lookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { BlockList, isIP, isIPv6, type LookupFunction } from "node:net";
import { domainToASCII } from "node:url";

import type { Json } from "./expressions.js";
import { assertRunning, ToolCallError } from "./model-call.js";

/** Where the HTTP calls of a workflow may go. Without it, a workflow that calls HTTP is rejected. */
export type HttpPolicy = Readonly<{
  /** Exact host names or IP addresses. A workflow cannot reach any other. */
  allowedHosts: readonly string[];
  /** Also allows addresses that are not public, such as `127.0.0.1` or those of an internal network. */
  allowPrivateAddresses?: boolean;
  /** For the whole call, from the name lookup to the end of the response. */
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Certificate authorities to trust instead of Node's own. Certificates are always checked. */
  ca?: string;
}>;

export type HttpHost = Readonly<{
  hosts: ReadonlySet<string>; anyAddress: boolean; timeoutMs: number; maxResponseBytes: number; ca?: string;
}>;

/** A known failure of a call. `details` holds the response's status, if there was one. */
export class HttpCallError extends ToolCallError {
  constructor(message: string, readonly details: Readonly<Record<string, Json>> = {}) {
    super(message);
    this.name = "HttpCallError";
  }
}

/** The time limit of a call ended before the call did. */
export class HttpDeadlineError extends HttpCallError {}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 1_048_576; // The limit of every value in a workflow.
const MAX_HOSTS = 64;
const MAX_ERROR_TEXT = 1024;
const ERROR_TYPE = "https://open-workflow-specification.org/dsl/errors/types/communication";
const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** The connection and the message framing belong to this client. */
export const OWN_HEADERS = new Set([
  "accept-encoding", "connection", "content-length", "expect", "host", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade",
]);
const PRIVATE_HEADERS = new Set(["authorization", "cookie", "proxy-authorization", "set-cookie"]);

const RESERVED = new BlockList();
for (const subnet of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
  // Of IPv6 only 2000::/3 is public at all. These parts of it are not, or lead to an IPv4 address.
  "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
]) {
  const [address, prefix] = subnet.split("/");
  RESERVED.addSubnet(address, Number(prefix), isIPv6(address) ? "ipv6" : "ipv4");
}
const PUBLIC_IPV6 = new BlockList();
PUBLIC_IPV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !RESERVED.check(address, "ipv4");
  return isIP(address) === 6 && PUBLIC_IPV6.check(address, "ipv6") && !RESERVED.check(address, "ipv6");
}

/** One spelling for every way to write a host; `undefined` if it is not one. */
function normalizedHost(name: unknown): string | undefined {
  if (typeof name !== "string" || name === "") return undefined;
  if (isIPv6(name)) return new URL(`http://[${name}]`).hostname.slice(1, -1);
  if (/[\s/\\?#@:%[\]]/.test(name)) return undefined;
  const host = domainToASCII(name.replace(/\.$/, ""));
  return host === "" ? undefined : host;
}

function limit(value: number | undefined, otherwise: number, most: number, name: string): number {
  const selected = value ?? otherwise;
  if (!Number.isInteger(selected) || selected <= 0 || selected > most) throw new RangeError(`${name} is outside its bound`);
  return selected;
}

/** Checks the host's policy and copies it, so a later change cannot widen it for a run. */
export function admitHttp(policy: HttpPolicy | undefined): HttpHost | undefined {
  if (policy === undefined) return undefined;
  const { allowedHosts, allowPrivateAddresses = false, ca } = policy;
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0 || allowedHosts.length > MAX_HOSTS) throw new RangeError("http.allowedHosts is outside its bound");
  const hosts = (allowedHosts as readonly unknown[]).map(normalizedHost);
  if (!hosts.every((host) => host !== undefined)) throw new RangeError("http.allowedHosts has an invalid host");
  if (typeof allowPrivateAddresses !== "boolean") throw new RangeError("http.allowPrivateAddresses must be a boolean");
  if (ca !== undefined && (typeof ca !== "string" || ca === "")) throw new RangeError("http.ca must be a certificate");
  return {
    hosts: new Set(hosts), anyAddress: allowPrivateAddresses,
    timeoutMs: limit(policy.timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, "http.timeoutMs"),
    maxResponseBytes: limit(policy.maxResponseBytes, MAX_RESPONSE_BYTES, MAX_RESPONSE_BYTES, "http.maxResponseBytes"),
    ...(ca === undefined ? {} : { ca }),
  };
}

export type JsonObject = { [key: string]: Json };
export const isObject = (value: Json | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether the endpoint has a `{name}` template, which this component does not fill in. */
export const hasTemplate = (endpoint: string) => /[{}]/.test(endpoint);

export function target(endpoint: Json | undefined, host: HttpHost): URL {
  const text = isObject(endpoint) ? endpoint.uri : endpoint;
  if (typeof text !== "string" || text === "") throw new HttpCallError("http call requires endpoint");
  let url: URL | undefined;
  // `URL` would drop or change these characters, and then not reach what the workflow names.
  if (!/[\u0000-\u0020\u007f\\]/.test(text)) url = URL.parse(text) ?? undefined;
  if (url === undefined || (url.protocol !== "http:" && url.protocol !== "https:")) throw new HttpCallError("protocol endpoint must be an absolute HTTP(S) URL");
  if (hasTemplate(text)) throw new HttpCallError("protocol endpoint templates are not supported");
  if (url.username !== "" || url.password !== "") throw new HttpCallError("protocol endpoint cannot contain credentials");
  const name = url.hostname.replace(/^\[|\]$/g, "");
  if (!host.hosts.has(normalizedHost(name) ?? "")) throw new HttpCallError(`protocol host is not allowed: ${name}`);
  return url;
}

/** Every character but the unreserved ones is escaped. Throws if the text is not valid Unicode. */
export const percentEncoded = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const escaped = (text: string) => percentEncoded(text).replaceAll("%20", "+");

/** A number, text or boolean as core writes it. `null` is empty text. */
export function scalarText(value: string | number | boolean | null): string {
  if (value === null) return "";
  if (typeof value !== "number" || value === 0 || Math.abs(value) >= 1e-4) return String(value);
  return value.toExponential().replace(/-(\d)$/, "-0$1");
}

/** As in core, this replaces the whole query of the endpoint. */
export function setQuery(url: URL, pairs: readonly (readonly [string, string])[]): void {
  url.search = pairs.map(([name, value]) => `${escaped(name)}=${escaped(value)}`).join("&");
}

function withQuery(url: URL, query: Json | undefined): void {
  if (query === undefined || query === null) return;
  const pairs: [string, string][] = [];
  if (!isObject(query)) throw new HttpCallError("http query must be an object");
  for (const [name, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "object" && item !== null) throw new HttpCallError("http query values must be text, numbers or booleans");
      pairs.push([name, scalarText(item)]);
    }
  }
  try {
    setQuery(url, pairs);
  } catch {
    throw new HttpCallError("http query must be valid text");
  }
}

/** Without `operation` the request only reads, so nobody has to recognize a repetition of it. */
export function requestHeaders(headers: Json | undefined, body?: Buffer, operation?: string): Record<string, string> {
  const own: Record<string, string> = {
    "accept-encoding": "identity",
    ...(operation === undefined ? {} : { "x-owa-operation-id": operation, "idempotency-key": operation }),
    ...(body === undefined ? {} : { "content-length": String(body.length) }),
  };
  const result: Record<string, string> = {
    accept: "*/*", "user-agent": "open-workflow-agent", ...(body === undefined ? {} : { "content-type": "application/json" }),
  };
  if (headers !== undefined && headers !== null) {
    if (!isObject(headers)) throw new HttpCallError("http headers must be an object");
    for (const [name, value] of Object.entries(headers)) {
      const key = name.toLowerCase();
      if (OWN_HEADERS.has(key)) throw new HttpCallError(`http header cannot be set by a workflow: ${key}`);
      if (typeof value !== "string" && typeof value !== "number") throw new HttpCallError("http header values must be text or numbers");
      try {
        http.validateHeaderName(name);
        http.validateHeaderValue(name, scalarText(value));
      } catch {
        throw new HttpCallError("http headers must be valid");
      }
      result[key] = scalarText(value);
    }
  }
  return { ...result, ...own };
}

/** The addresses the call may connect to. If one address of a name is not public, none is used. */
async function addresses(url: URL, host: HttpHost): Promise<{ address: string; family: number }[]> {
  const name = url.hostname.replace(/^\[|\]$/g, "");
  let found: { address: string; family: number }[];
  try {
    found = isIP(name) === 0 ? await lookup(name, { all: true }) : [{ address: name, family: isIP(name) }];
  } catch {
    throw new HttpCallError("protocol endpoint could not be resolved");
  }
  if (found.length === 0 || (!host.anyAddress && !found.every(({ address }) => isPublicAddress(address)))) {
    throw new HttpCallError("protocol endpoint resolves to a disallowed IP address");
  }
  return found;
}

export type HttpRequest = Readonly<{ method: string; url: URL; headers: Record<string, string>; body?: Buffer; redirect?: boolean }>;
export type Answer = Readonly<{ status: number; reason: string; headers: Record<string, string>; body: Buffer }>;

async function send({ url, method, headers, body }: HttpRequest, host: HttpHost, signal: AbortSignal, onSend?: () => void): Promise<Answer> {
  const approved = await addresses(url, host);
  signal.throwIfAborted();
  // The connection uses the checked addresses, so a second lookup cannot lead elsewhere.
  const pinned: LookupFunction = (_name, options, done) => {
    if (options.all) done(null, approved);
    else done(null, approved[0].address, approved[0].family);
  };
  const secure = url.protocol === "https:";
  // An agent of its own ignores proxies of the environment and keeps no connection.
  const agent = secure ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
  onSend?.();
  try {
    const response = await new Promise<http.IncomingMessage>((resolve, fail) => {
      const options = { method, headers, agent, signal, lookup: pinned, setDefaultHeaders: true };
      const request = secure ? https.request(url, { ...options, rejectUnauthorized: true, ca: host.ca }, resolve) : http.request(url, options, resolve);
      request.on("error", fail);
      request.end(body);
    });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > host.maxResponseBytes) throw new HttpCallError("HTTP response exceeds configured maximum size");
      chunks.push(chunk);
    }
    const encoding = response.headers["content-encoding"];
    if (encoding !== undefined && encoding.toLowerCase() !== "identity" && size > 0) throw new HttpCallError("HTTP response encoding is not supported");
    const received: Record<string, string> = {};
    for (const [name, values] of Object.entries(response.headersDistinct)) received[name] = values!.join(", ");
    return { status: response.statusCode!, reason: response.statusMessage ?? "", headers: received, body: Buffer.concat(chunks) };
  } catch (error) {
    // The original message may name internal addresses, so it is dropped.
    throw error instanceof HttpCallError ? error : new HttpCallError("HTTP request failed");
  } finally {
    agent.destroy();
  }
}

const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

function responseText({ body, headers }: Answer): string {
  const charset = /charset\s*=\s*"?([^\s;"]+)/i.exec(headers["content-type"] ?? "")?.[1].toLowerCase();
  if (charset === "iso-8859-1" || charset === "latin-1" || charset === "latin1") return body.toString("latin1");
  try {
    return new TextDecoder(charset ?? "utf-8", { ignoreBOM: true }).decode(body);
  } catch {
    return UTF8.decode(body);
  }
}

/** The body as JSON, or else as text. */
function responseBody(answer: Answer): Json {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(answer.body)) as Json;
  } catch {
    return responseText(answer);
  }
}

const visible = (headers: Record<string, string>): JsonObject =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !PRIVATE_HEADERS.has(name)));

export const mediaType = (answer: Answer) => (answer.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();

/** The answer to one request. A status that is not a success is an error with that status. */
export async function ask(host: HttpHost, request: HttpRequest, signal: AbortSignal, onSend?: () => void): Promise<Answer> {
  const answer = await send(request, host, signal, onSend);
  // `redirect` accepts these statuses as results. No other location is ever visited.
  if (answer.status < 200 || answer.status >= (request.redirect ? 400 : 300)) {
    throw new HttpCallError("HTTP request failed with an error status", {
      status: answer.status, type: ERROR_TYPE, title: answer.reason,
      detail: [...UTF8.decode(answer.body)].slice(0, MAX_ERROR_TEXT).join(""),
    });
  }
  return answer;
}

/** The result of a call in one of the output modes of the workflow language. */
export function resultOf(answer: Answer, output: Json, { method, url, headers }: HttpRequest): Json {
  if (output === "raw") return answer.body.toString("base64");
  const content = responseBody(answer);
  if (output === "content") return content;
  return {
    status: answer.status, statusCode: answer.status, headers: visible(answer.headers), body: content, content,
    request: { method, uri: url.href, headers: visible(headers) },
  };
}

async function exchange(host: HttpHost, payload: Json, operation: string, signal: AbortSignal): Promise<Json> {
  const { method: verb, endpoint, headers, query, body, output = "content", redirect = false } = isObject(payload) ? payload : {} as JsonObject;
  if (typeof verb !== "string" || !METHOD.test(verb)) throw new HttpCallError("http method must be a valid token");
  const method = verb.toUpperCase();
  if (typeof redirect !== "boolean") throw new HttpCallError("http redirect must be a boolean");
  if (output !== "raw" && output !== "content" && output !== "response") throw new HttpCallError("unsupported HTTP output mode");
  const url = target(endpoint, host);
  withQuery(url, query);
  const sent = body === undefined || body === null ? undefined : Buffer.from(JSON.stringify(body), "utf8");
  const request = { method, url, headers: requestHeaders(headers, sent, operation), body: sent, redirect };
  return resultOf(await ask(host, request, signal), output, request);
}

/** Runs `work` within the host's time limit. It ends at once when the run stops. */
export async function withinLimit<T>(host: HttpHost, run: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  assertRunning(run);
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), host.timeoutMs);
  const signal = run === undefined ? late.signal : AbortSignal.any([run, late.signal]);
  // A name lookup cannot be cancelled, so the call does not wait for it.
  const ended = new Promise<never>((_, fail) => signal.addEventListener("abort", () => fail(new HttpDeadlineError("HTTP request deadline exceeded")), { once: true }));
  try {
    return await Promise.race([work(signal), ended]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One HTTP call of a workflow, within the host's policy. The server can use `operation` to recognize
 * a retry of the same call.
 */
export function callHttp(host: HttpHost, payload: Json, operation: string, run?: AbortSignal): Promise<Json> {
  return withinLimit(host, run, (signal) => exchange(host, payload, operation, signal));
}
