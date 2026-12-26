import assert from "node:assert/strict";
import test from "node:test";

import type { HttpPolicy } from "../src/http-call.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError } from "../src/workflow-execution.js";
import { scripted, serving, type Answer, type Seen } from "./http-server.js";

// The behavior shared with core is in `javascript-openapi-call.json`, which `http-call.test.ts` runs.

const LOCAL: HttpPolicy = { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true };
const JSON_TYPE = { "content-type": "application/json" };
const SOON = { timeout: 15_000 };

const description = (operation: Record<string, unknown> = {}, rest: Record<string, unknown> = {}, path = "/items") => ({
  openapi: "3.0.3", info: { title: "t", version: "1" },
  paths: { [path]: { get: { operationId: "op", responses: { 200: { description: "ok" } }, ...operation } } }, ...rest,
});
const workflow = (tasks: unknown[]) => JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "openapi-call", version: "1.0.0" }, do: tasks });
const call = (endpoint: unknown, rest: Record<string, unknown> = {}) => ({ call: "openapi", with: { document: { endpoint }, operationId: "op", ...rest } });

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string; details: Record<string, unknown> }> {
  const error = await promise.then(() => assert.fail("the workflow completed"), (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict() as { code: string; message: string; details: Record<string, unknown> };
}

type Served = { seen: Seen[]; running: Promise<{ output: unknown }> };

/** Runs one call. The server answers with `first`, a description or a whole answer, and then with `next`. */
async function calling(first: unknown, use: (served: Served) => Promise<void>, { rest, next = { body: "1", headers: JSON_TYPE }, caught = false }: {
  rest?: Record<string, unknown>; next?: Answer; caught?: boolean;
} = {}): Promise<void> {
  const { seen, listener } = scripted([typeof first === "object" && first !== null && "openapi" in first ? { json: first, headers: JSON_TYPE } : first as Answer, next]);
  await serving(listener, async (port) => {
    const task = { c: call(`http://127.0.0.1:${port}/api`, rest) };
    const retry = { retry: { limit: { attempt: { count: 2 } } }, do: [{ h: { set: "caught" } }] };
    await use({ seen, running: executeLiteralWorkflow(workflow([caught ? { t: { try: [task], catch: retry } } : task]), {}, { http: LOCAL }) });
  });
}

const refused = (first: unknown, reason: string, rest?: Record<string, unknown>) => calling(first, async ({ seen, running }) => {
  const { code, details } = await failure(running);
  assert.deepEqual([code, details.reason, seen.length], ["tool_error", reason, 1]);
}, { rest });
const works = (first: unknown, target: string, rest?: Record<string, unknown>) => calling(first, async ({ seen, running }) => {
  assert.equal((await running).output, 1);
  assert.equal(seen[1].target, target);
}, { rest });

test("OpenAPI calls are off unless the host allows HTTP", async () => {
  const { code, details } = await failure(executeLiteralWorkflow(workflow([{ c: call("http://127.0.0.1/api") }]), {}));
  assert.deepEqual({ code, details }, { code: "unsupported_workflow_feature", details: { reference: "/do/0/c" } });
  assert.ok(literalExecutionCapabilities().calls.includes("openapi"));
});

test("credentials, unsupported templates and other forms of the address are rejected before anything runs", async () => {
  const { seen, listener } = scripted([{ json: description(), headers: JSON_TYPE }]);
  await serving(listener, async (port) => {
    const url = `http://127.0.0.1:${port}/api`;
    for (const [task, at] of [
      [call(url, { authentication: { bearer: { token: "x" } } }), "authentication"], [call(url, { authentication: { use: "known" } }), "authentication"],
      [call(`${url}/{+id}`), "document/endpoint"], [call({ uri: url }), "document/endpoint"],
      [call({ uri: url, authentication: { use: "known" } }), "document/endpoint"],
    ] as const) {
      const { code, details } = await failure(executeLiteralWorkflow(workflow([{ first: call(url) }, { c: task }]), {}, { http: LOCAL }));
      assert.deepEqual({ code, details }, { code: "unsupported_workflow_feature", details: { reference: `/do/1/c/with/${at}` } });
    }
  });
  assert.equal(seen.length, 0);
});

test("a path that a URL would change is refused in every spelling", async () => {
  for (const path of ["/a/%2e%2e/b", "/a/.%2E/b", "/a/%2e/b", "/a/..", "/./a"]) await refused(description({}, {}, path), "normalization_changing_path");
  await refused(description({}, { servers: [{ url: "/v1/%2e%2e" }] }), "normalization_changing_path");
  await refused(description({ servers: [{ url: "/{v}", variables: { v: { default: "%2E%2e" } } }] }), "normalization_changing_path");
  const id = { name: "id", in: "path", required: true, schema: {} };
  // The value's `%` is escaped, so it is not a dot any more.
  await works(description({ parameters: [id] }, {}, "/a/{id}/b"), "/a/%252e%252e/b", { parameters: { id: "%2e%2e" } });
  await works(description({}, {}, "/a/..b/.c/..."), "/a/..b/.c/...");
});

test("a description cannot set the headers that belong to the connection", async () => {
  for (const name of ["Accept-Encoding", "Expect", "Connection", "Content-Length", "cookie", "Proxy-Authorization"]) {
    await refused(description({ parameters: [{ name, in: "header", schema: {} }] }), "unsupported_header_parameter");
  }
});

test("YAML that its versions read differently is refused", async () => {
  const yaml = (line: string) => ({
    headers: { "content-type": "application/yaml" },
    body: `openapi: 3.0.3\ninfo: {title: t, version: '1'}\nx-extra: {${line}}\npaths: {/items: {get: {operationId: op, responses: {'200': {description: ok}}}}}\n`,
  });
  for (const line of ["a: yes", "a: 010", "a: 0o10", "a: 1_000", "a: 1:30", "a: 2020-01-02", "a: .inf", "a: .nan", "yes: 1", "1: a", "null: a", "a: !!str b", "a: &b 1", "<<: {a: 1}", "a: 1, a: 2", "a: 9007199254740993"]) {
    await refused(yaml(line), "description_fetch_failed");
  }
  await works(yaml("a: 1, b: 1.5, c: true, d: null, e: 'yes', f: \"1:30\", g: text"), "/items");
});

test("names such as `constructor` are ordinary names", async () => {
  const parameters = ["constructor", "__proto__", "toString"].map((name) => ({ name, in: "query", schema: {} }));
  await works(description({ parameters }), "/items");
  const given = JSON.parse('{"constructor": 1, "__proto__": 2}') as Record<string, unknown>;
  await works(description({ parameters }), "/items?constructor=1&__proto__=2", { parameters: given });
  await refused(description({ servers: [{ url: "/{constructor}" }] }), "invalid_server_variable");
  await refused(description({ security: [{ constructor: [] }, {}] }), "unsupported_security");
  await refused({ ...description(), paths: { "/a": { $ref: "#/constructor" } } }, "invalid_reference_target");
});

test("a description has a limit in size and depth", async () => {
  const nested = (depth: number): unknown => (depth === 0 ? 1 : [nested(depth - 1)]);
  await works({ ...description(), extra: nested(31) }, "/items");
  await refused({ ...description(), extra: nested(32) }, "description_fetch_failed");
  await refused({ headers: JSON_TYPE, body: `{"openapi": "3.0.3", "a": ${"[".repeat(200_000)}${"]".repeat(200_000)}}` }, "description_fetch_failed");
  await refused({ headers: { "content-type": "application/yaml" }, body: "[".repeat(200_000) }, "description_fetch_failed");
  const base = 13; // The values of the description itself, and the list.
  await works({ ...description(), extra: Array(10_000 - base).fill(0) }, "/items");
  await refused({ ...description(), extra: Array(10_001 - base).fill(0) }, "description_fetch_failed");
});

test("a parameter that takes too long to check, or is not Unicode, is refused before the operation is sent", async () => {
  const parameters = [{ name: "q", in: "query", explode: false, schema: { type: "array", uniqueItems: true } }];
  const list = (length: number) => ({ parameters: { q: Array.from({ length }, (_, index) => index) } });
  await works(description({ parameters }), "/items?q=0%2C1%2C2", list(3));
  await refused(description({ parameters }), "invalid_parameters", list(1000));
  await refused(description({ parameters: [{ name: "q", in: "query" }] }), "invalid_parameters", { parameters: { q: "\ud800" } });
});

test("after the operation was sent, an unusable response is not caught and not repeated", async () => {
  const checked = { responses: { 200: { description: "ok", content: { "application/json": { schema: {} } } } } };
  for (const [operation, next, reason] of [
    [{}, { body: "9007199254740993" }, "invalid_response"], [{}, { body: "[".repeat(100) + "]".repeat(100) }, "invalid_response"],
    [{}, { body: "x", headers: { "content-encoding": "gzip" } }, "transport_or_response_failure"],
    [checked, { body: "9007199254740993" }, "response_schema_failed"], [checked, { body: "[".repeat(34) + "]".repeat(34) }, "response_schema_failed"],
    [checked, { body: JSON.stringify(Array(10_000).fill(0)) }, "response_schema_failed"], [checked, { base64: "Iv8i" }, "response_schema_failed"],
  ] as const) {
    await calling(description(operation), async ({ seen, running }) => {
      const { code, details } = await failure(running);
      assert.deepEqual([code, details.reason, seen.length], ["workflow_execution_error", reason, 2]);
    }, { next: { ...next, headers: { ...JSON_TYPE, ...("headers" in next ? next.headers : {}) } }, caught: true });
  }
  await calling(description(checked), async ({ running }) => assert.equal(((await running).output as unknown[]).length, 9999), { next: { body: JSON.stringify(Array(9999).fill(0)), headers: JSON_TYPE } });
});

test("a failed fork branch closes the request for a description", SOON, async () => {
  let arrived = () => {};
  let closed = () => {};
  const waiting = new Promise<void>((done) => { arrived = done; });
  const given = new Promise<void>((done) => { closed = done; });
  await serving(async (request, response) => {
    if (request.url === "/slow") {
      response.on("close", closed);
      arrived();
      return;
    }
    await waiting;
    response.writeHead(500).end();
  }, async (port) => {
    const branches = [{ slow: call(`http://127.0.0.1:${port}/slow`) }, { fails: { call: "http", with: { method: "GET", endpoint: `http://127.0.0.1:${port}/fails` } } }];
    const { details } = await failure(executeLiteralWorkflow(workflow([{ f: { fork: { branches } } }]), {}, { http: LOCAL }));
    assert.equal(details.status, 500);
    await given;
  });
});
