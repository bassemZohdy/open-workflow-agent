import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { admitDataSchema, firstViolation } from "../src/data-schema.js";
import type { Json } from "../src/expressions.js";

const cases = JSON.parse(await readFile(new URL("../../../../tests/fixtures/javascript-data-schema.json", import.meta.url), "utf8")) as {
  schema: Json; value: Json; violation: { path: string; validator: string } | null;
}[];

test("the first reported violation matches core for every shared schema case", () => {
  for (const [index, fixture] of cases.entries()) {
    admitDataSchema(fixture.schema);
    assert.deepEqual(firstViolation(fixture.schema, fixture.value) ?? null, fixture.violation, `case ${index}`);
  }
});
