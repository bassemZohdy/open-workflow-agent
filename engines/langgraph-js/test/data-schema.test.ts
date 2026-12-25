import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { admitDataSchema, DataSchemaError, firstViolation } from "../src/data-schema.js";
import type { Json } from "../src/expressions.js";

const cases = JSON.parse(await readFile(new URL("../../../../tests/fixtures/javascript-data-schema.json", import.meta.url), "utf8")) as {
  schema: Json; value: Json; violation?: { path: string; validator: string } | null; refused?: string;
}[];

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
