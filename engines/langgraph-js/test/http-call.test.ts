import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { createServer as createSecureServer } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { admitHttp, isPublicAddress, type HttpPolicy } from "../src/http-call.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";
import { selfSigned } from "./certificate.js";
import { scripted, serving, type Answer, type Seen } from "./http-server.js";
import { readFixture } from "./scripted-host.js";

type Case = {
  id: string; tasks: unknown[]; input: unknown; server: Answer[]; workflow?: Record<string, unknown>;
  requests: Omit<Seen, "operation" | "sameOperation">[]; operations: number[]; output?: unknown; error?: unknown;
};

const LOCAL: HttpPolicy = { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true };
// A call that is not stopped waits for its time limit, which is longer than this.
const SOON = { timeout: 15_000 };

function workflow(tasks: unknown[], fields: Record<string, unknown> = {}): string {
  return JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "http-call", version: "1.0.0" }, do: tasks, ...fields });
}

const get = (endpoint: unknown, rest: Record<string, unknown> = {}) => ({ call: "http", with: { method: "GET", endpoint, ...rest } });
const run = (endpoint: unknown, http?: HttpPolicy, rest?: Record<string, unknown>) =>
  executeLiteralWorkflow(workflow([{ c: get(endpoint, rest) }]), {}, { http });

async function failure(promise: Promise<unknown>): Promise<ReturnType<WorkflowExecutionError["asDict"]>> {
  const error = await promise.then(() => assert.fail("the workflow completed"), (reason: unknown) => reason);
  assert.ok(error instanceof WorkflowExecutionError, String(error));
  return error.asDict();
}

for (const recorded of await readFixture<Case[]>("javascript-http-call.json")) {
  test(`HTTP fixture: ${recorded.id}`, SOON, async () => {
    const { seen, listener } = scripted(recorded.server);
    await serving(listener, async (port) => {
      // Port 0 in a fixture stands for the port of the server.
      const fixture = JSON.parse(JSON.stringify(recorded).replaceAll("127.0.0.1:0", `127.0.0.1:${port}`)) as Case;
      const running = executeLiteralWorkflow(workflow(fixture.tasks, fixture.workflow), fixture.input, { http: LOCAL });
      if (fixture.error === undefined) assert.deepEqual(await running, { status: "completed", output: fixture.output });
      else assert.deepEqual(await failure(running), fixture.error);
      const operations = seen.map(({ operation }) => operation);
      assert.deepEqual(operations.map((item) => operations.indexOf(item)), fixture.operations);
      assert.ok(seen.every(({ sameOperation }) => sameOperation));
      assert.deepEqual(seen.map(({ operation: _, sameOperation: __, ...request }) => request), fixture.requests);
    });
  });
}

test("two runs of a workflow do not share an operation key", async () => {
  const { seen, listener } = scripted([{ body: "1" }]);
  await serving(listener, async (port) => { for (let turn = 0; turn < 2; turn++) await run(`http://127.0.0.1:${port}/`, LOCAL); });
  assert.match(seen[0].operation, /^[0-9a-f]{64}$/);
  assert.notEqual(seen[0].operation, seen[1].operation);
});

test("HTTP calls are off unless the host allows them", async () => {
  const expected = { code: "unsupported_workflow_feature", details: { reference: "/do/0/c" } };
  for (const options of [{}, { model: { complete: async () => "never" } }]) {
    const { code, details } = await failure(executeLiteralWorkflow(workflow([{ c: get("http://127.0.0.1/") }]), {}, options));
    assert.deepEqual({ code, details }, expected);
  }
  // Allowing HTTP does not allow the model.
  assert.equal((await failure(executeLiteralWorkflow(workflow([{ c: { call: "llm:1.0.0@default" } }]), {}, { http: LOCAL }))).code, "unsupported_workflow_feature");
});

test("credentials and endpoint templates are rejected before anything runs", async () => {
  const { seen, listener } = scripted([{ body: "1" }]);
  await serving(listener, async (port) => {
    const url = `http://127.0.0.1:${port}/`;
    for (const endpoint of [
      { uri: url, authentication: { bearer: { token: "x" } } }, { uri: url, authentication: { use: "known" } }, `${url}{id}`, { uri: `${url}{id}` },
    ]) {
      const { code, details } = await failure(executeLiteralWorkflow(workflow([{ first: get(url) }, { c: get(endpoint) }]), {}, { http: LOCAL }));
      assert.deepEqual({ code, details }, { code: "unsupported_workflow_feature", details: { reference: "/do/1/c/with/endpoint" } });
    }
    // An endpoint from data is checked when the call is reached.
    const { message } = await failure(executeLiteralWorkflow(workflow([{ c: get("${ .url }") }]), { url: `${url}{id}` }, { http: LOCAL }));
    assert.equal(message, "protocol endpoint templates are not supported");
  });
  assert.equal(seen.length, 0);
});

test("a policy is checked, and copied so that it cannot be widened", () => {
  assert.equal(admitHttp(undefined), undefined);
  for (const policy of [
    {}, { allowedHosts: [] }, { allowedHosts: "a.test" }, { allowedHosts: ["a.test"], timeoutMs: 0 }, { allowedHosts: ["a.test/x"] }, { allowedHosts: ["a.test:80"] },
    { allowedHosts: [""] }, { allowedHosts: [1] }, { allowedHosts: Array(65).fill("a.test") }, { allowedHosts: ["a.test"], timeoutMs: 120_001 },
    { allowedHosts: ["a.test"], maxResponseBytes: 1_048_577 }, { allowedHosts: ["a.test"], allowPrivateAddresses: "yes" }, { allowedHosts: ["a.test"], ca: "" },
  ]) assert.throws(() => admitHttp(policy as unknown as HttpPolicy), RangeError, JSON.stringify(policy));
  const allowedHosts = ["API.Test.", "bücher.test", "::1", "10.0.0.1"];
  const admitted = admitHttp({ allowedHosts })!;
  allowedHosts.push("other.test");
  assert.deepEqual([...admitted.hosts], ["api.test", "xn--bcher-kva.test", "::1", "10.0.0.1"]);
  assert.equal(admitted.anyAddress, false);
});

test("only public addresses count as public", () => {
  for (const address of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "192.169.0.1", "2606:4700:4700::1111", "2a00:1450::1"]) assert.ok(isPublicAddress(address), address);
  for (const address of [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001:db8::1", "2002:7f00:1::", "2001::1", "3fff::1", "localhost", "",
  ]) assert.ok(!isPublicAddress(address), address);
});

test("an allowed host is not reached at an address that is not public", async () => {
  const { seen, listener } = scripted([{ body: "1" }]);
  await serving(listener, async (port) => {
    for (const host of ["127.0.0.1", "localhost", "2130706433", "0x7f.1", "127.1", "[::ffff:127.0.0.1]"]) {
      const { code, message } = await failure(run(`http://${host}:${port}/`, { allowedHosts: ["127.0.0.1", "localhost", "::ffff:127.0.0.1"] }));
      assert.deepEqual([code, message], ["tool_error", "protocol endpoint resolves to a disallowed IP address"], host);
    }
  });
  assert.equal(seen.length, 0);
});

test("the connection uses the addresses that were checked, and all of them must be public", SOON, async (context) => {
  const { seen, listener } = scripted([{ body: "1" }]);
  let found: string[] = [];
  let lookups = 0;
  const lookup = async () => { lookups++; return found.map((address) => ({ address, family: 4 })); };
  context.mock.method(dns, "lookup", lookup as unknown as typeof dns.lookup);
  syncBuiltinESMExports();
  try {
    await serving(listener, async (port) => {
      const url = `http://name.invalid:${port}/`;
      const policy = { allowedHosts: ["name.invalid"], timeoutMs: 1000 };
      for (found of [["127.0.0.1"], ["192.0.2.1", "127.0.0.1"], ["8.8.8.8", "127.0.0.1"], ["127.0.0.1", "8.8.8.8"], []]) {
        assert.equal((await failure(run(url, policy))).message, "protocol endpoint resolves to a disallowed IP address", String(found));
      }
      assert.equal(seen.length, 0);
      // Nothing but the first lookup knows this name, so the connection made no lookup of its own.
      found = ["127.0.0.1"];
      lookups = 0;
      assert.deepEqual(await run(url, { ...policy, allowPrivateAddresses: true }), { status: "completed", output: 1 });
      assert.deepEqual([lookups, seen.length], [1, 1]);
    });
  } finally {
    context.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("a name is matched as the connection would use it", async () => {
  const { seen, listener } = scripted([{ body: "1" }]);
  await serving(listener, async (port) => {
    for (const host of ["LOCALHOST", "%6cocalhost"]) {
      assert.deepEqual(await run(`http://${host}:${port}/`, { ...LOCAL, allowedHosts: ["localhost"] }), { status: "completed", output: 1 }, host);
    }
    for (const url of [`http://127.0.0.1:${port}@evil.test/`, `http://evil.test/?127.0.0.1`, `http://127.0.0.1.evil.test/`, `http://evil.test\\@127.0.0.1:${port}/`, ` http://127.0.0.1:${port}/`]) {
      assert.equal((await failure(executeLiteralWorkflow(workflow([{ c: get("${ .url }") }]), { url }, { http: LOCAL }))).code, "tool_error", url);
    }
  });
  assert.equal(seen.length, 2);
});

test("a workflow cannot set the headers that belong to the connection", async () => {
  const { seen, listener } = scripted([{ body: "1" }]);
  await serving(listener, async (port) => {
    for (const name of ["Host", "content-length", "Transfer-Encoding", "Connection", "Upgrade", "Accept-Encoding"]) {
      assert.equal((await failure(run(`http://127.0.0.1:${port}/`, LOCAL, { headers: { [name]: "1" } }))).message, `http header cannot be set by a workflow: ${name.toLowerCase()}`);
    }
    for (const headers of [{ "a b": "1" }, { a: "1\r\nHost: evil.test" }, { a: "\u0000" }]) {
      assert.equal((await failure(run(`http://127.0.0.1:${port}/`, LOCAL, { headers }))).message, "http headers must be valid");
    }
  });
  assert.equal(seen.length, 0);
});

test("a response is limited in size, also while it is still arriving", SOON, async () => {
  await serving((_request, response) => { response.write("x".repeat(600)); setTimeout(() => response.write("x".repeat(600)), 20); }, async (port) => {
    const { code, message } = await failure(run(`http://127.0.0.1:${port}/`, { ...LOCAL, maxResponseBytes: 1000 }));
    assert.deepEqual([code, message], ["tool_error", "HTTP response exceeds configured maximum size"]);
  });
  await serving((_request, response) => response.end("x".repeat(1000)), async (port) => {
    assert.deepEqual(await run(`http://127.0.0.1:${port}/`, { ...LOCAL, maxResponseBytes: 1000 }), { status: "completed", output: "x".repeat(1000) });
  });
});

test("a call has a time limit, also when the response keeps arriving", SOON, async () => {
  await serving((_request, response) => { const timer = setInterval(() => response.write("x"), 20); response.on("close", () => clearInterval(timer)); }, async (port) => {
    const { code, message } = await failure(run(`http://127.0.0.1:${port}/`, { ...LOCAL, timeoutMs: 200 }));
    assert.deepEqual([code, message], ["tool_error", "HTTP request deadline exceeded"]);
  });
});

test("a broken or encoded response is an error", async () => {
  await serving((_request, response) => { response.writeHead(200, { "content-length": "10" }).write("x"); response.socket!.end(); }, async (port) => {
    assert.equal((await failure(run(`http://127.0.0.1:${port}/`, LOCAL))).message, "HTTP request failed");
  });
  await serving((_request, response) => response.writeHead(200, { "content-encoding": "gzip" }).end("x"), async (port) => {
    assert.equal((await failure(run(`http://127.0.0.1:${port}/`, LOCAL))).message, "HTTP response encoding is not supported");
  });
});

test("a response that JavaScript cannot hold exactly is not caught and not repeated", async () => {
  for (const body of ["9007199254740993", "[1e400]", "[".repeat(100) + "]".repeat(100), "[".repeat(200_000) + "]".repeat(200_000)]) {
    const { seen, listener } = scripted([{ body }]);
    await serving(listener, async (port) => {
      const tasks = [{ t: { try: [{ c: get(`http://127.0.0.1:${port}/`) }], catch: { retry: { limit: { attempt: { count: 2 } } }, do: [{ h: { set: { caught: true } } }] } } }];
      assert.deepEqual(await failure(executeLiteralWorkflow(workflow(tasks), {}, { http: LOCAL })), {
        code: "workflow_execution_error", message: "HTTP request returned an unusable outcome", details: { reason: "invalid_response", instance: "/do/0/t/try/0/c" },
      });
    });
    assert.equal(seen.length, 1);
  }
});

test("a failed fork branch closes the request of another", SOON, async () => {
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
    const branches = ["slow", "fails"].map((name) => ({ [name]: get(`http://127.0.0.1:${port}/${name}`) }));
    const { details } = await failure(executeLiteralWorkflow(workflow([{ f: { fork: { branches } } }]), {}, { http: LOCAL }));
    assert.equal((details as { status: number }).status, 500);
    await given;
  });
});

test("the environment's proxy is not used", async () => {
  const { seen, listener } = scripted([{ body: "1" }]);
  const before = { ...process.env };
  Object.assign(process.env, { HTTP_PROXY: "http://127.0.0.1:1", http_proxy: "http://127.0.0.1:1", NODE_USE_ENV_PROXY: "1" });
  try {
    await serving(listener, async (port) => assert.deepEqual(await run(`http://127.0.0.1:${port}/`, LOCAL), { status: "completed", output: 1 }));
  } finally {
    process.env = before;
  }
  assert.equal(seen.length, 1);
});

test("the certificate of an HTTPS server is checked", async () => {
  const good = selfSigned("localhost");
  const secure = async (identity: { key: string; cert: string }, ca: string | undefined) => {
    const server = createSecureServer(identity, (_request, response) => response.end("1"));
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    try {
      return await run(`https://localhost:${(server.address() as AddressInfo).port}/`, { allowedHosts: ["localhost"], allowPrivateAddresses: true, ca });
    } finally {
      server.close();
    }
  };
  assert.deepEqual(await secure(good, good.cert), { status: "completed", output: 1 });
  const other = selfSigned("other.test");
  const old = selfSigned("localhost", -3_600_000);
  for (const [identity, ca] of [[good, undefined], [good, other.cert], [other, other.cert], [old, old.cert]] as const) {
    assert.equal((await failure(secure(identity, ca))).message, "HTTP request failed");
  }
});
