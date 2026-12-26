import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Validator } from "@cfworker/json-schema";
import { parse } from "yaml";

import { loadWorkflowDefinition, WorkflowDefinitionError } from "../src/workflow-definition.js";

type Schema = Record<string, unknown>;
/** Keywords removed from the row's subschema, an instance, and whether Python accepts it. */
type Check = [removed: string[], instance: unknown, accepted: boolean];
type Row = { id: string; pointer: string; keyword: string; checks: Check[] };
/** The value at `at` becomes `value`. Constraints in `hidden_by` reject the same value. */
type Change = { at: string; value: unknown; hidden_by?: string[] };
/** The Python suite `test_schema_constraint_workflows.py` explains the three effects. */
type Case = { id: string; pointer: string; workflow: string; effect: "rejects" | "allows" | "accepts"; changes?: Change[] };

const root = new URL("../../../../", import.meta.url);
const schema = parse(await readFile(new URL("resources/open-workflow/1.0.3/workflow.yaml", root), "utf8")) as Schema;
const rows = JSON.parse(await readFile(new URL("tests/fixtures/schema-constraint-cases.json", root), "utf8")) as Row[];

/** The subschema that contains the row's keyword. */
function enclosing({ pointer, keyword }: Row): Schema {
  assert.ok(pointer.endsWith(`/${keyword}`), pointer);
  return parent(schema, pointer)[0];
}

/** The object that holds the value at `pointer`, and its key there. */
function parent(document: Schema, pointer: string): [Schema, string] {
  const parts = pointer.split("/").slice(1).map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  const last = parts.pop()!;
  return [parts.reduce((node, part) => node[part] as Schema, document), last];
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

const { workflows, constraints } = JSON.parse(await readFile(
  new URL("tests/fixtures/schema-constraint-workflows.json", root), "utf8")) as { workflows: Record<string, Schema>; constraints: Case[] };

async function admits(workflow: Schema): Promise<boolean> {
  try {
    await loadWorkflowDefinition(JSON.stringify(workflow));
    return true;
  } catch (error) {
    assert.ok(error instanceof WorkflowDefinitionError && /^schema validation failed|^workflow root must be an object$/.test(error.message), String(error));
    return false;
  }
}

function admitsWithout(pointers: string[], workflow: Schema): boolean {
  const reduced = structuredClone(schema);
  for (const pointer of pointers) {
    const [node, keyword] = parent(reduced, pointer);
    delete node[keyword];
  }
  return new Validator(reduced, "2020-12").validate(workflow).valid;
}

test("the official schema's constraints decide the admission of whole workflows as in Python", async () => {
  assert.equal(constraints.length, 730);
  for (const [name, workflow] of Object.entries(workflows)) assert.ok(await admits(workflow), name);
  const different: string[] = [];
  for (const { id, pointer, workflow, effect, changes = [] } of constraints) {
    if (effect === "allows" && admitsWithout([pointer], workflows[workflow]!)) different.push(id);
    for (const { at, value, hidden_by: hidden = [] } of changes) {
      let changed = structuredClone(workflows[workflow]!);
      if (at === "") changed = value as Schema;
      else {
        const [node, key] = parent(changed, at);
        node[key] = value;
      }
      const same = await admits(changed) === (effect === "accepts") &&
        (effect === "accepts" || (!admitsWithout(hidden, changed) && admitsWithout([...hidden, pointer], changed)));
      if (!same) different.push(`${id} ${pointer} at ${at}: ${JSON.stringify(value)}`);
    }
  }
  assert.deepEqual(different, []);
});
