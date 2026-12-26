import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

import type { HttpPolicy } from "../src/http-call.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError } from "../src/workflow-execution.js";
import { scripted, serving, type Answer, type Seen } from "./http-server.js";

// The behavior shared with core is in `javascript-mcp-call.json`, which `http-call.test.ts` runs.

const LOCAL: HttpPolicy = { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true };
const answer = (result: unknown): Answer => ({ json: { jsonrpc: "2.0", id: "@id", result }, headers: { "content-type": "application/json" } });
const HELLO = answer({ resultType: "complete", content: [] });

const workflow = (tasks: unknown[]) => JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "mcp-call", version: "1.0.0" }, do: tasks });
const call = (endpoint: unknown, { headers, ...rest }: Record<string, unknown> = {}) => ({
  call: "mcp", with: { method: "tools/call", parameters: { name: "t" }, transport: { http: { endpoint, ...(headers === undefined ? {} : { headers }) } }, ...rest },
});

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string; details: Record<string, unknown> }> {
  const error = await promise.then(() => assert.fail("the workflow completed"), (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict() as { code: string; message: string; details: Record<string, unknown> };
}

type Served = { seen: Seen[]; running: Promise<{ output: unknown }> };

async function calling(given: Answer, rest: Record<string, unknown>, use: (served: Served) => Promise<void>): Promise<void> {
  const { seen, listener } = scripted([given]);
  await serving(listener, async (port) => {
    await use({ seen, running: executeLiteralWorkflow(workflow([{ c: call(`http://127.0.0.1:${port}/mcp`, rest) }]), {}, { http: LOCAL }) });
  });
}

test("MCP calls are off unless the host allows HTTP", async () => {
  const { code, details } = await failure(executeLiteralWorkflow(workflow([{ c: call("http://127.0.0.1/mcp") }]), {}));
  assert.deepEqual({ code, details }, { code: "unsupported_workflow_feature", details: { reference: "/do/0/c" } });
  assert.ok(literalExecutionCapabilities().calls.includes("mcp"));
});

test("processes, other versions, credentials and unsupported templates are rejected before anything runs", async () => {
  const { seen, listener } = scripted([HELLO]);
  await serving(listener, async (port) => {
    const url = `http://127.0.0.1:${port}/mcp`;
    for (const [task, at] of [
      [call(url, { transport: { stdio: { command: "server" } } }), "/transport"],
      [call(url, { protocolVersion: "2025-06-18" }), "/protocolVersion"],
      [call(url, { protocolVersion: " 2026-07-28" }), "/protocolVersion"],
      [call(`${url}/{+name}`), "/transport/http/endpoint"],
      [call({ uri: url, authentication: { bearer: { token: "x" } } }), "/transport/http/endpoint"],
    ] as const) {
      const { code, details } = await failure(executeLiteralWorkflow(workflow([{ first: call(url) }, { c: task }]), {}, { http: LOCAL }));
      assert.deepEqual({ code, details }, { code: "unsupported_workflow_feature", details: { reference: `/do/1/c/with${at}` } });
    }
  });
  assert.equal(seen.length, 0);
});

test("a header that cannot be sent is a known failure", async () => {
  for (const headers of [{ "X-One": "a\nb" }, { "X One": "a" }, { "Content-Length": "5" }]) {
    await calling(HELLO, { headers }, async ({ seen, running }) => {
      assert.equal((await failure(running)).code, "tool_error");
      assert.equal(seen.length, 0);
    });
  }
});

test("parameters that only other versions or Python know are refused or passed on as they are", async () => {
  for (const parameters of [{ name: "t", task: { ttl: 5 } }, { name: "t", _meta: { progressToken: true } }]) {
    await calling(HELLO, { parameters }, async ({ seen, running }) => {
      assert.deepEqual((await failure(running)).details.reason, "invalid_parameters");
      assert.equal(seen.length, 0);
    });
  }
  await calling(HELLO, { parameters: { name: "t", _meta: { progress_token: 7 } } }, async ({ seen, running }) => {
    await running;
    assert.equal((seen[0].body as { params: { _meta: Record<string, unknown> } }).params._meta.progress_token, 7);
  });
});

test("content without its type is an unknown outcome", async () => {
  await calling(answer({ resultType: "complete", content: [{ text: "x" }] }), {}, async ({ running }) => {
    const { code, details } = await failure(running);
    assert.deepEqual([code, details.reason], ["workflow_execution_error", "invalid_protocol_outcome"]);
  });
});

test("an answer that is not UTF-8 is an unknown outcome", async () => {
  await serving((request, response) => {
    let body = "";
    request.on("data", (part) => { body += part; }).on("end", () => {
      const text = `{"jsonrpc":"2.0","id":${JSON.stringify((JSON.parse(body) as { id: string }).id)},"result":{"resultType":"complete","content":[{"type":"text","text":"`;
      response.writeHead(200, { "content-type": "application/json" }).end(Buffer.concat([Buffer.from(text), Buffer.from([0xff]), Buffer.from('"}]}}')]));
    });
  }, async (port) => {
    const { code, details } = await failure(executeLiteralWorkflow(workflow([{ c: call(`http://127.0.0.1:${port}/mcp`) }]), {}, { http: LOCAL }));
    assert.deepEqual([code, details.reason], ["workflow_execution_error", "invalid_response"]);
  });
});

test("a time limit that ends before the request is sent can be caught", async (context) => {
  context.mock.method(dns, "lookup", (() => new Promise(() => {})) as unknown as typeof dns.lookup);
  syncBuiltinESMExports();
  context.after(() => { context.mock.restoreAll(); syncBuiltinESMExports(); });
  const slow = (limit: unknown, own?: unknown) => ({ c: { ...call("http://slow.test/mcp", own === undefined ? {} : { timeout: own }), ...(limit === undefined ? {} : { timeout: { after: limit } }) } });
  for (const [task, expected] of [
    [slow(undefined, { milliseconds: 20 }), { status: 500, reason: "timeout" }],
    [slow({ milliseconds: 20 }), { status: 408, reason: null }],
  ] as const) {
    const caught = { t: { try: [task], catch: { as: "e", do: [{ h: { set: { status: "${ $e.status }", reason: "${ $e.reason }" } } }] } } };
    const { output } = await executeLiteralWorkflow(workflow([caught]), {}, { http: { ...LOCAL, allowedHosts: ["slow.test"] } });
    assert.deepEqual(output, expected);
  }
});
