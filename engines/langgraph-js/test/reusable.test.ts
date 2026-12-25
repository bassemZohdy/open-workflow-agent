import assert from "node:assert/strict";
import test from "node:test";

import { literalExecutionCapabilities, executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

const DOCUMENT = { dsl: "1.0.3", namespace: "tests", name: "reusable", version: "1.0.0" };
const set = { set: { ok: true } };
const oops = { type: "https://errors.test/oops", status: 418, title: "Oops" };
const hour = { after: { hours: 1 } };

function run(tasks: unknown[], use: unknown, workflow: object = {}) {
  return executeLiteralWorkflow(JSON.stringify({ document: DOCUMENT, do: tasks, use, ...workflow }), {});
}

async function failure(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    assert.ok(error instanceof WorkflowExecutionError, String(error));
    return error.asDict();
  }
  assert.fail("the workflow completed");
}

test("the first unknown name is reported before the run, in core's order", async () => {
  const raise = (error: string) => ({ raise: { error } });
  const use = { errors: { oops }, retries: { again: {} }, timeouts: { hour } };
  const rows: [unknown[], object, string, string][] = [
    [[{ a: { ...raise("no"), timeout: "no" } }], { timeout: "no" }, "timeouts", "/timeout"],
    [[{ a: { ...raise("no"), timeout: "no" } }], {}, "timeouts", "/do/0/a/timeout"],
    [[{ a: set }, { "b/~": raise("no") }], {}, "errors", "/do/1/b~1~0/raise/error"],
    [[{ a: raise("again") }], {}, "errors", "/do/0/a/raise/error"],
    [[{ a: raise("constructor") }], {}, "errors", "/do/0/a/raise/error"],
    [[{ a: { try: [{ t: raise("no") }], catch: { retry: "no", do: [{ h: raise("no") }] } } }], {}, "retries", "/do/0/a/catch/retry"],
    [[{ a: { try: [{ t: raise("no") }], catch: { retry: "again", do: [{ h: raise("no") }] } } }], {}, "errors", "/do/0/a/catch/do/0/h/raise/error"],
    [[{ a: { try: [{ t: raise("no") }], catch: { do: [{ h: raise("oops") }] } } }], {}, "errors", "/do/0/a/try/0/t/raise/error"],
    [[{ a: { for: { in: "${ [] }" }, do: [{ d: { ...set, timeout: "no" } }] } }], {}, "timeouts", "/do/0/a/do/0/d/timeout"],
    [[{ a: { fork: { branches: [{ x: set }, { y: { do: [{ d: raise("no") }] } }] } } }], {}, "errors", "/do/0/a/fork/branches/1/y/do/0/d/raise/error"],
  ];
  for (const [tasks, workflow, section, reference] of rows) {
    const expected = { code: "workflow_semantic_error", message: `unknown reusable ${section} reference`, details: { reference } };
    assert.deepEqual(await failure(run(tasks, use, workflow)), expected);
  }
});

test("a named entry is checked where it is used", async () => {
  const rows: [unknown[], unknown, object][] = [
    [[{ a: { ...set, timeout: "t" } }], { timeouts: { t: { after: "P1Y" } } }, {
      code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile", details: { reference: "/do/0/a/timeout" },
    }],
    [[{ a: { try: [{ s: set }], catch: { retry: "r", do: [{ h: set }] } } }], { retries: { r: { delay: "P1Y" } } }, {
      code: "workflow_semantic_error", message: "invalid duration: P1Y", details: {},
    }],
    [[{ a: { try: [{ s: set }], catch: { retry: "r", do: [{ h: set }] } } }], { retries: { r: { when: "${ $output }" } } }, {
      code: "expression_error", message: "invalid jq expression", details: { reference: "/do/0/a/catch/retry/when" },
    }],
    [[{ a: { raise: { error: "e" } } }], { errors: { e: { ...oops, detail: "${ .secret }" } } }, {
      code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile", details: { reference: "/do/0/a/raise/error" },
    }],
  ];
  for (const [tasks, use, expected] of rows) assert.deepEqual(await failure(run(tasks, use)), expected);
});

test("the other sections of `use` must be empty", async () => {
  const sections = {
    authentications: { basic: { basic: { username: "u", password: "p" } } }, functions: { "a/b": set }, secrets: ["token"],
    extensions: [{ x: { extend: "all", before: [{ s: set }] } }], catalogs: { c: { endpoint: "https://catalog.test/" } },
  };
  for (const [section, entries] of Object.entries(sections)) {
    assert.deepEqual(await failure(run([{ a: set }], { errors: { oops }, [section]: entries })), {
      code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile", details: { reference: `/use/${section}` },
    });
  }
  assert.deepEqual(literalExecutionCapabilities().reusable, ["errors", "retries", "timeouts"]);
});
