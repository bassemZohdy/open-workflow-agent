import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

import type { HttpPolicy } from "../src/http-call.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError } from "../src/workflow-execution.js";
import { scripted, serving, type Answer, type Seen } from "./http-server.js";

// The behavior shared with core is in `javascript-a2a-call.json`, which `http-call.test.ts` runs.

const LOCAL: HttpPolicy = { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true };
const SEND = { method: "message/send", parameters: { message: { parts: [{ text: "hello" }] } } };
const MESSAGE = { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "hi" }] };
const TASK = { id: "t", contextId: "c", status: { state: "TASK_STATE_COMPLETED" } };
const answer = (result: unknown): Answer => ({ json: { jsonrpc: "2.0", id: "@id", result }, headers: { "content-type": "application/json" } });
const HELLO = answer({ message: MESSAGE });

const workflow = (tasks: unknown[]) => JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "a2a-call", version: "1.0.0" }, do: tasks });
const call = (given: Record<string, unknown>) => ({ call: "a2a", with: { ...SEND, ...given } });

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string; details: Record<string, unknown> }> {
  const error = await promise.then(() => assert.fail("the workflow completed"), (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict() as { code: string; message: string; details: Record<string, unknown> };
}

type Served = { seen: Seen[]; running: Promise<{ output: unknown }> };

async function calling(answers: Answer[], given: (url: string) => Record<string, unknown>, use: (served: Served) => Promise<void>): Promise<void> {
  const { seen, listener } = scripted(answers);
  await serving(listener, async (port) => {
    await use({ seen, running: executeLiteralWorkflow(workflow([{ c: call(given(`http://127.0.0.1:${port}/a2a`)) }]), {}, { http: LOCAL }) });
  });
}

test("A2A calls are off unless the host allows HTTP", async () => {
  const { code, details } = await failure(executeLiteralWorkflow(workflow([{ c: call({ server: "http://127.0.0.1/a2a" }) }]), {}));
  assert.deepEqual({ code, details }, { code: "unsupported_workflow_feature", details: { reference: "/do/0/c" } });
  assert.ok(literalExecutionCapabilities().calls.includes("a2a"));
});

test("credentials and unsupported templates are rejected before anything runs", async () => {
  const { seen, listener } = scripted([HELLO]);
  await serving(listener, async (port) => {
    const url = `http://127.0.0.1:${port}/a2a`;
    const authentication = { bearer: { token: "x" } };
    for (const [given, at] of [
      [{ server: `${url}/{+name}` }, "/server"],
      [{ server: { uri: `${url}/{+name}` } }, "/server/uri"],
      [{ server: { uri: url, authentication } }, "/server"],
      [{ agentCard: { endpoint: `${url}/{+name}` } }, "/agentCard/endpoint"],
      [{ agentCard: { endpoint: { uri: url, authentication } } }, "/agentCard/endpoint"],
      [{ agentCard: { endpoint: { uri: url } } }, "/agentCard/endpoint"],
    ] as const) {
      const { code, details } = await failure(executeLiteralWorkflow(workflow([{ first: call({ server: url }) }, { c: call(given) }]), {}, { http: LOCAL }));
      assert.deepEqual({ code, details }, { code: "unsupported_workflow_feature", details: { reference: `/do/1/c/with${at}` } });
    }
  });
  assert.equal(seen.length, 0);
});

test("a template in the address of an agent card is a known failure", async () => {
  const card = (port: string) => ({
    name: "n", description: "d", version: "1", capabilities: {}, defaultInputModes: ["text"], defaultOutputModes: ["text"],
    skills: [{ id: "s", name: "n", description: "d", tags: [] }], supportedInterfaces: [{ url: `http://127.0.0.1:${port}/{name}`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
  });
  await calling([{ json: card("0"), headers: { "content-type": "application/json" } }], (url) => ({ agentCard: { endpoint: url } }), async ({ seen, running }) => {
    const { code, message } = await failure(running);
    assert.deepEqual([code, message], ["tool_error", "protocol endpoint templates are not supported"]);
    assert.deepEqual(seen.map(({ method }) => method), ["GET"]);
  });
});

test("a request over the size limit is not sent", async () => {
  await calling([HELLO], (server) => ({ server, parameters: { message: { parts: [{ text: "${ \"x\" * 1048400 }" }] } } }), async ({ seen, running }) => {
    const { code, details } = await failure(running);
    assert.deepEqual([code, details.reason, seen.length], ["tool_error", "request_limit", 0]);
  });
});

test("an answer that Python would convert or that is too long is an unknown outcome", async () => {
  const list = { method: "tasks/list", parameters: { pageSize: 5 } };
  const get = { method: "tasks/get", parameters: { id: "t" } };
  for (const [given, result] of [
    [list, { tasks: [], totalSize: "5" }],
    [get, { ...TASK, context_id: "c" }],
    [get, { ...TASK, status: { state: "TASK_STATE_COMPLETED", timestamp: 5 } }],
    [get, { ...TASK, history: Array(1001).fill(MESSAGE) }],
    [list, { tasks: Array(1001).fill(TASK) }],
  ] as const) {
    await calling([answer(result)], (server) => ({ server, ...given }), async ({ running }) => {
      const { code, details } = await failure(running);
      assert.deepEqual([code, details.reason], ["workflow_execution_error", "invalid_result"]);
    });
  }
});

test("an answer that is not UTF-8 is an unknown outcome", async () => {
  await serving((request, response) => {
    let body = "";
    request.on("data", (part) => { body += part; }).on("end", () => {
      const [before, after] = JSON.stringify({ jsonrpc: "2.0", id: (JSON.parse(body) as { id: string }).id, result: { message: { ...MESSAGE, parts: [{ text: "|" }] } } }).split("|");
      response.writeHead(200, { "content-type": "application/json" }).end(Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]));
    });
  }, async (port) => {
    const { code, details } = await failure(executeLiteralWorkflow(workflow([{ c: call({ server: `http://127.0.0.1:${port}/a2a` }) }]), {}, { http: LOCAL }));
    assert.deepEqual([code, details.reason], ["workflow_execution_error", "invalid_response"]);
  });
});

test("a message keeps its id when it is sent again, and has another in the next run", async () => {
  const ids: string[] = [];
  await serving((request, response) => {
    let body = "";
    request.on("data", (part) => { body += part; }).on("end", () => {
      const { id, params } = JSON.parse(body) as { id: string; params: { message: { messageId: string } } };
      ids.push(params.message.messageId);
      const outcome = ids.length % 2 === 1 ? { error: { code: 1, message: "busy" } } : { result: { message: MESSAGE } };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...outcome }));
    });
  }, async (port) => {
    const retried = { t: { try: [{ c: call({ server: `http://127.0.0.1:${port}/a2a` }) }], catch: { retry: { delay: { milliseconds: 1 }, limit: { attempt: { count: 1 } } }, do: [{ f: { set: "failed" } }] } } };
    for (let turn = 0; turn < 2; turn++) await executeLiteralWorkflow(workflow([retried]), {}, { http: LOCAL });
  });
  assert.equal(ids.length, 4);
  assert.deepEqual([ids[0] === ids[1], ids[2] === ids[3], ids[0] === ids[2]], [true, true, false]);
});

test("a time limit that ends before the request is sent can be caught", async (context) => {
  context.mock.method(dns, "lookup", (() => new Promise(() => {})) as unknown as typeof dns.lookup);
  syncBuiltinESMExports();
  context.after(() => { context.mock.restoreAll(); syncBuiltinESMExports(); });
  const http = { ...LOCAL, allowedHosts: ["slow.test"] };
  const caught = (task: unknown) => workflow([{ t: { try: [{ c: task }], catch: { as: "e", do: [{ h: { set: { status: "${ $e.status }", reason: "${ $e.reason }" } } }] } } }]);
  for (const [given, reason] of [
    [{ server: "http://slow.test/a2a" }, "timeout"],
    [{ agentCard: { endpoint: "http://slow.test/card" } }, "card_fetch_failed"],
  ] as const) {
    const own = await executeLiteralWorkflow(caught(call(given)), {}, { http: { ...http, timeoutMs: 20 } });
    assert.deepEqual(own.output, { status: 500, reason });
    const task = await executeLiteralWorkflow(caught({ ...call(given), timeout: { after: { milliseconds: 20 } } }), {}, { http });
    assert.deepEqual(task.output, { status: 408, reason: null });
  }
});
