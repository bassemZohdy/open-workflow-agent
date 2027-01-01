import assert from "node:assert/strict";
import test from "node:test";

import { WorkflowDefinitionError } from "../src/workflow-definition.js";
import { executeLiteralWorkflow, literalExecutionCapabilities, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";
import { withServer } from "./http-server.js";
import { BEGIN, countingModel, definition, during, execute, interrupt, newFile, refused } from "./stored-runs.js";

const ENDPOINT = "https://catalog.test/root";
const at = (name: string, endpoint = `${ENDPOINT}/`) => `${endpoint}functions/${name}/1.0.0/function.yaml`;
const http = (fields: object, more: object = {}) => JSON.stringify({ call: "http", with: { method: "post", endpoint: "https://localhost/a", ...fields }, ...more });
const calling = (name = "f", endpoint: unknown = ENDPOINT) => definition([{ c: { call: `${name}:1.0.0@trusted` } }], { use: { catalogs: { trusted: { endpoint } } } });
const failure = (code: string, message: string) => (error: unknown) => error instanceof WorkflowExecutionError && error.code === code && error.message === message;

test("the capabilities name the functions of the host", () => {
  assert.equal(literalExecutionCapabilities().catalogCalls, "host_functions");
});

test("the host cannot give a function that is not one call of a protocol without credentials", async () => {
  const run = (source: string, address = at("f")) => executeLiteralWorkflow(definition([{ a: { set: { x: 1 } } }]), {}, { catalogFunctions: { [address]: source } });
  for (const source of [
    "", "[", "text", '{"set": {"x": 1}}', '{"run": {"shell": {"command": "ls"}}}', '{"call": "other:1.0.0@trusted"}', '{"call": "f"}', '{"call": "grpc"}',
    '{"call": "http", "with": {"$ref": "https://catalog.test/with.json"}}', '{"call": "http", "with": {"method": "get"}}',
    http({ headers: { Authorization: "Bearer x" } }), http({ headers: { cookie: "a=b" } }), "a: &a [1]\nb: *c\n",
  ]) await assert.rejects(run(source), WorkflowDefinitionError, source);
  // Data of the application can use these names.
  await run(http({ body: { authorization: "text" } }));
  for (const address of ["http://catalog.test/f", "https://user@catalog.test/f", "https://catalog.test/f#a", "https://CATALOG.test/f", "text"]) {
    await assert.rejects(run(http({}), address), TypeError, address);
  }
  const many = Object.fromEntries(Array.from({ length: 257 }, (_, index) => [at(`f${index}`), http({})]));
  await assert.rejects(executeLiteralWorkflow(definition([{ a: { set: {} } }]), {}, { catalogFunctions: many }), RangeError);
});

test("the address of a function follows the layout of the specification", async () => {
  for (const [endpoint, address] of [
    [ENDPOINT, at("f")],
    [`${ENDPOINT}///`, at("f")],
    [{ uri: ENDPOINT }, at("f")],
    ["https://github.com/o/r", at("f", "https://raw.githubusercontent.com/o/r/refs/heads/main/")],
    ["https://github.com/o/r/tree/a/b", at("f", "https://raw.githubusercontent.com/o/r/refs/heads/a/b/")],
    ["https://gitlab.com/g/p", at("f", "https://gitlab.com/g/p/-/raw/main/")],
    ["https://gitlab.com/g/p/-/tree/dev", at("f", "https://gitlab.com/g/p/-/raw/dev/")],
  ] as const) {
    // Only a function that was found gets as far as the missing host policy for HTTP.
    await assert.rejects(executeLiteralWorkflow(calling("f", endpoint), {}, { catalogFunctions: { [address]: http({}) } }), (error: unknown) =>
      error instanceof WorkflowExecutionError && error.code === "unsupported_workflow_feature" && error.reference === "/do/0/c", address);
  }
});

test("a catalog with credentials or without a place is refused", async () => {
  const run = (endpoint: unknown) => executeLiteralWorkflow(calling("f", endpoint), {}, { catalogFunctions: { [at("f")]: http({}) } });
  await assert.rejects(run({ uri: ENDPOINT, authentication: { bearer: { token: "private" } } }),
    failure("workflow_schema_error", "workflow catalog authentication is not allowed; configure credentials in deployment"));
  await assert.rejects(run("https://github.com/o"), failure("workflow_schema_error", "GitHub catalog endpoint must include owner and repository"));
  for (const endpoint of ["http://catalog.test", "https://u:p@catalog.test/root"]) {
    await assert.rejects(run(endpoint), failure("unsupported_workflow_feature", "external catalogs require absolute HTTPS endpoints"));
  }
});

test("a call reaches only https addresses at allowed hosts and sends no credentials of its own", async () => {
  await withServer({ server: [{ echo: true }], http: { trusted: true }, url: "https://localhost:0/a" }, async ({ url }, policy, seen) => {
    const run = (fields: object, input: unknown, more: object = {}) =>
      executeLiteralWorkflow(calling(), input, { http: policy, catalogFunctions: { [at("f")]: http({ endpoint: url, ...fields }, more) } });
    await assert.rejects(run({ endpoint: "${ .to }" }, { to: url.replace("https", "http") }), failure("unsupported_workflow_feature", "external catalogs require absolute HTTPS endpoints"));
    await assert.rejects(run({ headers: "${ .headers }" }, { headers: { Authorization: "x" } }),
      failure("unsupported_workflow_feature", "external catalog invocation authorization headers are disabled"));
    await assert.rejects(run({ endpoint: "https://elsewhere.test/a" }, {}), WorkflowExecutionError);
    assert.equal(seen!.length, 0);
    await run({ endpoint: "${ .to }" }, { to: url });
    assert.equal(seen!.length, 1);
  });
});

test("an extension does not surround the call inside a function", async () => {
  await withServer({ server: [{ echo: true }], http: { trusted: true }, url: "https://localhost:0/a" }, async ({ url }, policy) => {
    const extend = { use: { catalogs: { trusted: { endpoint: ENDPOINT } }, extensions: [{ e: { extend: "all", before: [{ b: { set: "${ $context }", export: { as: "${ . + 1 }" } } }] } }] } };
    const source = definition([{ c: { call: "f:1.0.0@trusted", output: { as: "${ $context }" } } }], { ...extend, input: { from: "${ 0 }" } });
    const { output } = await executeLiteralWorkflow(source, 0, { http: policy, catalogFunctions: { [at("f")]: http({ endpoint: url }) } });
    assert.equal(output, 1);
  });
});

test("a stored run continues only with the functions that it started with", async (context) => {
  await withServer({ server: [{ echo: true }], http: { trusted: true }, url: "https://localhost:0/a" }, async ({ url }, policy, seen) => {
    const source = definition([BEGIN, { w: { wait: { milliseconds: 400 } } }, { c: { call: "f:1.0.0@trusted", output: { as: "${ .body }" } } }], { use: { catalogs: { trusted: { endpoint: ENDPOINT } } } });
    const options = (body: string): WorkflowOptions => ({ http: policy, model: countingModel().model, catalogFunctions: { [at("f")]: http({ endpoint: url, body: { v: body } }) } });
    const file = await newFile(context);
    await interrupt(file, source, options("one"));
    await during(file, async (store) => {
      await assert.rejects(execute(store, source, options("two")), refused("conflict"));
      assert.equal(seen!.length, 0);
      assert.deepEqual((await execute(store, source, options("one"))).output, { v: "one" });
    });
  });
});
