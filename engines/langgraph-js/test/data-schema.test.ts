import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { admitDataSchema, DataSchemaError, firstViolation } from "../src/data-schema.js";
import type { Json } from "../src/expressions.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

type Case = { schema: Json; value: Json; violation?: { path: string; validator: string } | null; refused?: string };
type DocumentCase = Case & { resource?: string; documents: Record<string, Json>; reference?: string };
const shared = JSON.parse(await readFile(new URL("../../../../tests/fixtures/javascript-data-schema.json", import.meta.url), "utf8")) as (Case | DocumentCase)[];
const documentCases = shared.filter((fixture): fixture is DocumentCase => "documents" in fixture);
const cases = shared.filter((fixture) => !("documents" in fixture));

test("the first reported violation matches core for every shared schema case", () => {
  for (const [index, fixture] of cases.entries()) {
    if (fixture.refused !== undefined) {
      const reason = fixture.refused === "invalid inline data schema" ? "invalid" : "reference";
      assert.throws(() => admitDataSchema(fixture.schema), (error) => error instanceof DataSchemaError && error.reason === reason, `case ${index}`);
      continue;
    }
    admitDataSchema(fixture.schema);
    assert.deepEqual(firstViolation(fixture.schema, fixture.value) ?? null, fixture.violation, `case ${index}`);
  }
});

const unsupported = (path: string) => (error: unknown) =>
  error instanceof DataSchemaError && error.reason === "unsupported" && error.path === path;

test("patterns that core accepts and this engine cannot match are rejected at admission", () => {
  for (const pattern of ["(?=a)", "(?<!a)b", "(?i)a", "(?P<n>a)", "(a)\\1", "a++", "\\B", "\\012", "\\N{DIGIT ONE}", "\\ud83d", "a{5001}", "(?:a{100}){100}", "((){5000}){5000}", `a{${"0".repeat(30)}1}`, "(".repeat(51) + ")".repeat(51)]) {
    assert.throws(() => admitDataSchema({ pattern }), unsupported("/pattern"), pattern);
  }
  assert.throws(() => admitDataSchema({ properties: { a: { patternProperties: { "(?=/)": {} } } } }), unsupported("/properties/a/patternProperties/(?=~1)"));
  // Core reports a malformed schema first.
  assert.throws(() => admitDataSchema({ pattern: "a++", type: "text" }), new DataSchemaError("invalid"));
});

test("rules for names whose result would depend on the order of the data are rejected", () => {
  for (const propertyNames of [{ minLength: 2, pattern: "a" }, { $ref: "#/$defs/a" }, { allOf: [{ minLength: 2 }, { pattern: "a" }] }, { if: true, then: { minLength: 2 } }] as Json[]) {
    assert.throws(() => admitDataSchema({ $defs: { a: true }, propertyNames }), unsupported("/propertyNames"));
  }
});

test("a name that two subschemas have is rejected", () => {
  const twice = { $defs: { a: { $anchor: "n" }, b: { $anchor: "n" } } };
  assert.throws(() => admitDataSchema(twice), unsupported("/$defs/a/$anchor"));
  admitDataSchema({ $defs: { a: { $anchor: "n" } }, const: { $anchor: "n" } });
});

test("no pattern can keep the engine busy", () => {
  const schema = { pattern: "^(a|a|a?)*(a*)*$" };
  admitDataSchema(schema);
  assert.deepEqual(firstViolation(schema, `${"a".repeat(20_000)}b`), { path: "root", validator: "pattern" });
  const slow = { items: { pattern: "(?:[ab]{0,60}){60}c" } };
  admitDataSchema(slow);
  assert.throws(() => firstViolation(slow, ["ab".repeat(5_000)]), new DataSchemaError("limit"));
});

const workflow = (parts: Record<string, Json>, name = "schemas") =>
  JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name, version: "1.0.0" }, do: [{ t: { set: { ok: true } } }], ...parts });
const texts = (documents: Record<string, Json>) => Object.fromEntries(Object.entries(documents).map(([uri, document]) => [uri, JSON.stringify(document)]));
const A = "https://s.test/a.json";
const B = "https://s.test/b.json";

test("schema documents of the host give core's result for every shared case", async () => {
  assert.equal(documentCases.length, 113);
  for (const [index, fixture] of documentCases.entries()) {
    const schema: Json = fixture.resource === undefined ? { document: fixture.schema } : { resource: { endpoint: fixture.resource } };
    const run = executeLiteralWorkflow(workflow({ input: { schema } }), fixture.value, { schemas: texts(fixture.documents) });
    if (fixture.refused === undefined && fixture.violation === null) {
      assert.deepEqual(await run, { status: "completed", output: { ok: true } }, `case ${index}`);
      continue;
    }
    await assert.rejects(run, (error) => {
      assert.ok(error instanceof WorkflowExecutionError);
      const { code, message, details } = error.asDict() as { code: string; message: string; details: Record<string, Json> };
      assert.equal(code, "workflow_semantic_error");
      if (fixture.refused !== undefined) assert.deepEqual([message, details.reference], [fixture.refused, fixture.reference], `case ${index}`);
      else assert.deepEqual({ path: details.path, validator: details.validator }, fixture.violation, `case ${index}`);
      return true;
    });
  }
});

const refuses = (reference: string, code = "unsupported_workflow_feature") => (error: unknown) => {
  assert.ok(error instanceof WorkflowExecutionError);
  assert.deepEqual([error.code, error.reference], [code, reference]);
  return true;
};

test("a schema document that the host does not pass is refused before the run", async () => {
  const schemas = texts({ [A]: { minimum: 3 }, [B]: { items: { $ref: "c.json" } }, "https://s.test/d.json": { $id: "https://other.test/x/d.json", $ref: "a.json" } });
  const run = (schema: Json, given = schemas) => executeLiteralWorkflow(workflow({ input: { schema } }), 5, { schemas: given });
  assert.equal((await run({ resource: { name: "a", endpoint: { uri: A } } })).status, "completed");
  for (const endpoint of ["https://s.test/A.json", "https://s.test/a.json?", "http://s.test/a.json", "HTTPS://s.test/a.json", "https://s.test/./a.json", "https://s.test/{name}.json", "${ .uri }",
    { uri: A, authentication: { bearer: { token: "t" } } }] as Json[]) {
    await assert.rejects(run({ resource: { endpoint } }), refuses("/input/schema/resource"), JSON.stringify(endpoint));
  }
  await assert.rejects(executeLiteralWorkflow(workflow({ input: { schema: { resource: { endpoint: A } } } }), 5), refuses("/input/schema/resource"));
  await assert.rejects(run({ resource: { endpoint: A } }, {}), refuses("/input/schema/resource"));
  await assert.rejects(run({ resource: { endpoint: B } }), refuses(`${B}/items/$ref`));
  // The reference starts from the document's own `$id`, where the host has nothing.
  await assert.rejects(run({ resource: { endpoint: "https://s.test/d.json" } }), refuses("https://s.test/d.json/$ref"));
  for (const $ref of ["a.json", "", "//s.test/a.json"]) await assert.rejects(run({ document: { items: { $ref } } }), refuses("/input/schema/document/items/$ref"));
  await assert.rejects(run({ resource: { endpoint: A } }, texts({ [A]: { const: { x: { $dynamicRef: "#" } }, items: { $ref: "#/const/x" } } })), refuses(`${A}/const/x/$dynamicRef`));
  // The inline schema would have the address of another document that it uses.
  await assert.rejects(run({ document: { $id: A, $ref: "e.json" } }, { ...schemas, "https://s.test/e.json": '{"items": {"$ref": "a.json"}}' }), refuses("/input/schema/document/$id"));
  assert.equal((await run({ document: { $id: A, items: { $ref: A } } })).status, "completed");
});

test("an address of its own below the root must be clear to every library", async () => {
  for (const $id of ["n.json", "", "https://s.test/n.json#", "https://s.test/n.json?", "https://S.test/%", "a b:c"]) {
    assert.throws(() => admitDataSchema({ $defs: { a: { $id } } }), unsupported("/$defs/a/$id"), $id);
  }
  admitDataSchema({ $id: "https://s.test/x/a", $defs: { a: { $id: "n.json" } } });
  // Two schemas with one address: which one a reference means depends on the library.
  assert.throws(() => admitDataSchema({ $defs: { a: { $id: A }, b: { $id: A } } }), unsupported("/$defs/b/$id"));
  assert.throws(() => admitDataSchema({ $defs: { a: { $id: "urn:x:a", $ref: "b.json" } } }), unsupported("/$defs/a/$ref"));
  assert.throws(() => admitDataSchema({ $id: A, $ref: "#/const", const: { $id: B, type: "string" } }), unsupported("/const/$id"));
  // Data that a reference uses as a schema, below another `$id`.
  assert.throws(() => admitDataSchema({ $ref: "#/$defs/a/const", $defs: { a: { $id: A, const: { type: "string" } } } }), unsupported("/$ref"));
});

test("every data schema can use the documents, also in a child workflow", async () => {
  const schemas = texts({ [A]: { type: "object", required: ["n"] }, [B]: { $id: "https://s.test/other", minimum: 1 }, "https://s.test/c.json": { $id: "https://s.test/other", minimum: 2 } });
  const schema = { resource: { endpoint: A } };
  for (const section of ["input", "output", "export"]) {
    const run = (input: Json, set: Json) => executeLiteralWorkflow(workflow({ do: [{ t: { set, [section]: { schema } } }] }), input, { schemas });
    assert.equal((await run({ n: 1 }, { n: 1 })).status, "completed");
    await assert.rejects(run({}, { m: 1 }), refuses("/do/0/t", "workflow_semantic_error"), section);
  }
  const child = workflow({ input: { schema }, do: [{ t: { set: "${ .n }" } }] }, "child");
  const parent = (n: string) => workflow({ do: [{ t: { run: { workflow: { namespace: "tests", name: "child", version: "1.0.0", input: { [n]: 7 } } } } }] });
  assert.equal((await executeLiteralWorkflow(parent("n"), {}, { schemas, workflows: [child] })).output, 7);
  await assert.rejects(executeLiteralWorkflow(parent("m"), {}, { schemas, workflows: [child] }), WorkflowExecutionError);
  // Two documents with one identifier: each workflow can use one of them.
  const use = (...names: string[]) => workflow({ do: names.map((name) => ({ [name]: { set: { ok: true }, input: { schema: { resource: { endpoint: `https://s.test/${name}.json` } } } } })) }, "use");
  const twice = use("b", "c");
  await assert.rejects(executeLiteralWorkflow(twice, 5, { schemas }), refuses("https://s.test/other", "workflow_semantic_error"));
  assert.equal((await executeLiteralWorkflow(use("b"), 5, { schemas, workflows: [use("c")] })).status, "completed");
});

test("the documents of the host are checked before anything runs", async () => {
  const run = (schemas: unknown) => executeLiteralWorkflow(workflow({}), {}, { schemas: schemas as Record<string, string> });
  for (const uri of ["a.json", "http://s.test/a", "https://s.test", "https://s.test/a#", "https://s.test/a#b", "https://u:p@s.test/a", "https://u@s.test/a", "https://S.test/a", "https://s.test/x/../a", "https://s.test/a b", ""]) {
    await assert.rejects(run({ [uri]: "{}" }), TypeError, uri);
  }
  for (const text of ["5", "[]", "null", "{", "a: 1\na: 2", "", "a: &x [*x]", "a: 2020-01-01", "1: 2"]) {
    await assert.rejects(run({ [A]: text }), (error) => error instanceof Error && error.message.startsWith(`schemas[${A}]: `), text);
  }
  await assert.rejects(run({ [A]: {} }), RangeError);
  await assert.rejects(run(Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`${A}${index}`, "{}"]))), RangeError);
  await assert.rejects(run(Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`${A}${index}`, " ".repeat(1_000_000)]))), RangeError);
  const yaml = await executeLiteralWorkflow(workflow({ input: { schema: { resource: { endpoint: A } } } }), 5, { schemas: { [A]: "type: integer\nminimum: 3\n" } });
  assert.equal(yaml.status, "completed");
});
