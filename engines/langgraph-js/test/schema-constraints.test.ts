import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Validator } from "@cfworker/json-schema";
import { parse } from "yaml";

type Schema = Record<string, unknown>;
/** Keywords removed from the row's subschema, an instance, and whether Python accepts it. */
type Check = [removed: string[], instance: unknown, accepted: boolean];
type Row = { id: string; pointer: string; keyword: string; checks: Check[] };

const root = new URL("../../../../", import.meta.url);
const schema = parse(await readFile(new URL("resources/open-workflow/1.0.3/workflow.yaml", root), "utf8")) as Schema;
const rows = JSON.parse(await readFile(new URL("tests/fixtures/schema-constraint-cases.json", root), "utf8")) as Row[];

/** The subschema that contains the row's keyword. */
function enclosing({ pointer, keyword }: Row): Schema {
  assert.ok(pointer.endsWith(`/${keyword}`), pointer);
  let node: unknown = schema;
  for (const part of pointer.slice(0, -keyword.length - 1).split("/").slice(1)) {
    node = (node as Schema)[part.replaceAll("~1", "/").replaceAll("~0", "~")];
  }
  return node as Schema;
}

/** The engine validates definitions with this validator and dialect. It marks the schema it gets, hence the copy. */
function accepts(sub: Schema, removed: string[], instance: unknown): boolean {
  const kept = Object.fromEntries(Object.entries(sub).filter(([keyword]) => !removed.includes(keyword)));
  const standalone = sub === schema ? kept : { $schema: schema.$schema, $defs: schema.$defs, ...kept };
  return new Validator(structuredClone(standalone), "2020-12").validate(instance).valid;
}

test("the official schema's constraints hold here as in Python", () => {
  assert.equal(rows.length, 741);
  const different = rows.flatMap((row) => {
    const sub = enclosing(row);
    assert.ok(row.keyword in sub, row.id);
    return row.checks.filter(([removed, instance, accepted]) => accepts(sub, removed, instance) !== accepted)
      .map(([removed, instance]) => `${row.id} ${row.pointer} without [${removed}]: ${JSON.stringify(instance)}`);
  });
  assert.deepEqual(different, []);
});
