import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import test from "node:test";

import type { HttpPolicy } from "../src/http-call.js";
import { ToolCallError } from "../src/model-call.js";
import { protocolTools, type ProtocolTool } from "../src/protocol-tools.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";
import { type HttpCase, scripted, serving, withServer } from "./http-server.js";
import { readFixture, scriptedModel } from "./scripted-host.js";

type Fixture = HttpCase & { id: string; tools: ProtocolTool[]; requests: unknown[][]; sent: unknown[]; results?: unknown[][]; error?: unknown };

const LOCAL: HttpPolicy = { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true };
const JSON_TYPE = { "content-type": "application/json" };
const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "tools", version: "1.0.0" }, do: [{ a: { call: "agent:1.0.0@default" } }] });
const use = (policy: HttpPolicy, tool: ProtocolTool, request: unknown, signal = new AbortController().signal) => protocolTools(policy, [tool])[0].invoke(request as never, { signal });
const mcp = (port: number, rest: object = {}): ProtocolTool => ({ name: "t", call: "mcp", with: { transport: { http: { endpoint: `http://127.0.0.1:${port}/mcp` } }, ...rest } });

for (const fixture of await readFixture<Fixture[]>("javascript-protocol-tools.json")) {
  test(`agent tool matches shared fixture: ${fixture.id}`, () => withServer(fixture, async ({ tools, requests, sent, results, error }, http, seen) => {
    const prompts: { tools: string[]; tool_results?: { result: unknown }[] }[] = [];
    const model = scriptedModel({ responses: [...requests.map((tool_calls) => ({ tool_calls })), "done"] }, prompts);
    const run = executeLiteralWorkflow(source, { input: "q" }, { model, agentTools: protocolTools(http!, tools) });
    if (error === undefined) {
      assert.equal((await run).output, "done");
      assert.deepEqual(prompts.slice(1).map(({ tool_results }) => tool_results!.map(({ result }) => result)), results);
    } else {
      await assert.rejects(run, (reason) => {
        assert.ok(reason instanceof WorkflowExecutionError);
        assert.deepEqual(reason.asDict(), error);
        return true;
      });
    }
    assert.deepEqual(prompts[0].tools, tools.map(({ name }) => name));
    assert.equal(new Set(seen!.map(({ operation }) => operation)).size, seen!.length);
    assert.deepEqual(seen!.map(({ operation: _, sameOperation, ...request }) => {
      assert.ok(sameOperation);
      return request;
    }), sent);
  }));
}

test("an agent can call one operation of an OpenAPI description, and only with parameters", async () => {
  const description = {
    openapi: "3.0.3", info: { title: "t", version: "1" },
    paths: {
      "/items/{id}": { get: { operationId: "read", parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }], responses: { 200: { description: "ok" } } } },
      "/items": { delete: { operationId: "remove", responses: { 200: { description: "ok" } } } },
    },
  };
  const { seen, listener } = scripted([{ json: description, headers: JSON_TYPE }, { json: { n: 7 }, headers: JSON_TYPE }]);
  await serving(listener, async (port) => {
    const tool: ProtocolTool = { name: "read", call: "openapi", with: { document: { endpoint: `http://127.0.0.1:${port}/api.json` }, operationId: "read" } };
    assert.deepEqual(await use(LOCAL, tool, { parameters: { id: 7 } }), { n: 7 });
    assert.deepEqual(seen.map(({ method, target }) => `${method} ${target}`), ["GET /api.json", "GET /items/7"]);
    for (const request of [{ operationId: "remove" }, { document: { endpoint: "http://127.0.0.1/x" } }, { output: "raw" }, { redirect: true }, { method: "get" }]) {
      await assert.rejects(use(LOCAL, tool, request), ToolCallError);
    }
  });
  assert.equal(seen.length, 2);
});

test("a tool reaches only hosts that its policy allows", async () => {
  const { seen, listener } = scripted([{ json: {}, headers: JSON_TYPE }]);
  await serving(listener, async (port) => {
    for (const policy of [{ allowedHosts: ["example.test"], allowPrivateAddresses: true }, { allowedHosts: ["127.0.0.1"] }]) {
      await assert.rejects(use(policy, mcp(port), { parameters: { name: "x" } }), ToolCallError);
    }
  });
  assert.equal(seen.length, 0);
});

test("changing the host's objects later does not change a tool", async () => {
  const { seen, listener } = scripted([{ json: { jsonrpc: "2.0", id: "@id", result: { resultType: "complete", content: [] } }, headers: JSON_TYPE }]);
  await serving(listener, async (port) => {
    const own = { transport: { http: { endpoint: `http://127.0.0.1:${port}/mcp` } }, method: "tools/call" };
    const allowedHosts = ["127.0.0.1"];
    const [tool] = protocolTools({ allowedHosts, allowPrivateAddresses: true }, [{ name: "t", call: "mcp", with: own }]);
    own.transport.http.endpoint = "http://127.0.0.1:1/other";
    own.method = "tools/list";
    allowedHosts.length = 0;
    await tool.invoke({ parameters: { name: "x" } }, { signal: new AbortController().signal });
  });
  assert.deepEqual(seen.map(({ target, headers }) => [target, headers["mcp-method"]]), [["/mcp", "tools/call"]]);
});

test("the request of a tool ends when the time of the tool is over", async () => {
  let closed = 0;
  await serving((_, response) => { response.on("close", () => { closed++; }); }, async (port) => {
    const model = scriptedModel({ responses: [{ tool_call: { name: "t", arguments: { parameters: { name: "x" } } } }] });
    await assert.rejects(executeLiteralWorkflow(source, {}, { model, agentTools: protocolTools(LOCAL, [mcp(port)]), toolTimeoutMs: 200 }),
      (error: WorkflowExecutionError) => error.message === "agent tool outcome remains unresolved" && (error.asDict().details as { reason?: string }).reason === "timeout");
    for (const until = Date.now() + 2000; closed === 0 && Date.now() < until;) await pause(5);
    assert.equal(closed, 1);
  });
});

test("tools that cannot be used are refused before a run", () => {
  for (const tool of [{ name: "t", call: "http", with: {} }, { name: "t", call: "toString", with: {} }, { name: "t", call: "mcp" }, { name: "t", call: "mcp", with: [] }]) {
    assert.throws(() => protocolTools(LOCAL, [tool as unknown as ProtocolTool]), RangeError);
  }
  assert.throws(() => protocolTools(undefined as unknown as HttpPolicy, []), RangeError);
});
