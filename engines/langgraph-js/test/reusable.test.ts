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
    authentications: { basic: { basic: { username: "u", password: "p" } } }, secrets: ["token"],
    extensions: [{ x: { extend: "all", before: [{ s: set }] } }], catalogs: { c: { endpoint: "https://catalog.test/" } },
  };
  for (const [section, entries] of Object.entries(sections)) {
    assert.deepEqual(await failure(run([{ a: set }], { errors: { oops }, [section]: entries })), {
      code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile", details: { reference: `/use/${section}` },
    });
  }
  assert.deepEqual(literalExecutionCapabilities().reusable, ["errors", "retries", "timeouts", "functions"]);
});

const outside = (reference: string) => ({
  code: "unsupported_workflow_feature", message: "feature is outside the JavaScript literal execution profile", details: { reference },
});

test("functions that core refuses are rejected before the run", async () => {
  const semantic = (message: string, details: object) => ({ code: "workflow_semantic_error", message, details });
  const recursive = (reference: string) => semantic("recursive reusable function references are not enabled", { reference });
  const shadow = (reference: string) => semantic("reusable functions cannot shadow protocol or catalog calls", { reference });
  const start = [{ a: set }];
  const chain = (length: number) => Object.fromEntries(Array.from({ length }, (_, index) =>
    [`f${String(index).padStart(3, "0")}`, index + 1 === length ? set : { call: `f${String(index + 1).padStart(3, "0")}` }]));
  const rows: [unknown[], Record<string, unknown>, unknown][] = [
    [start, { r: { call: "r" } }, recursive("/use/functions/r/call")],
    [start, { "p/": { do: [{ x: { call: "q" } }] }, q: { try: [{ y: { call: "p/" } }], catch: { do: [{ z: set }] } } }, recursive("/use/functions/p~1/call")],
    [start, { a: { try: [{ y: set }], catch: { do: [{ z: { call: "a" } }] } } }, recursive("/use/functions/a/call")],
    [start, { a: { fork: { branches: [{ y: set }, { z: { call: "a" } }] } } }, recursive("/use/functions/a/call")],
    [start, chain(33), semantic("reusable function depth exceeds 32", { reference: "/use/functions/f032" })],
    [start, { b: { call: "a" }, a: { call: "b" } }, recursive("/use/functions/b/call")],
    [start, { b: { set: "${ ( }" }, a: { set: "${ ( }" } }, { code: "expression_error", message: "invalid jq expression", details: { reference: "/use/functions/b/set" } }],
    [start, { r: { call: "r" }, s: { ...set, timeout: "no" } }, semantic("unknown reusable timeouts reference", { reference: "/use/functions/s/timeout" })],
    [start, { r: { call: "r" }, http: set }, recursive("/use/functions/r/call")],
    [start, { http: set }, shadow("/use/functions/http")],
    [start, { "x:1.0.0-rc.1+b@cat": set }, shadow("/use/functions/x:1.0.0-rc.1+b@cat")],
    [start, { "llm:1.0.0@default": set }, shadow("/use/functions/llm:1.0.0@default")],
    [start, { f: { set: { x: "${ ( }" } } }, { code: "expression_error", message: "invalid jq expression", details: { reference: "/use/functions/f/set" } }],
    [[{ a: { call: "f" } }, { b: set }], { f: { ...set, then: "b" } },
      semantic("transition target must belong to the current scope", { reference: "/use/functions/f/then", target: "b" })],
    // A function sees neither the loop variables nor the caught error of its caller.
    [[{ l: { for: { in: "${ [1] }" }, do: [{ a: { call: "f" } }] } }], { f: { set: { v: "${ $item }" } } },
      { code: "expression_error", message: "invalid jq expression", details: { reference: "/use/functions/f/set" } }],
    [[{ a: { call: "g" } }], { f: set }, outside("/do/0/a")],
    [[{ a: { call: "constructor" } }], { f: set }, outside("/do/0/a")],
    [start, { f: { call: "llm:1.0.0@default" } }, outside("/use/functions/f")],
    [[{ k: { fork: { branches: [{ a: { call: "f" } }, { b: set }] } } }], { f: { ...set, then: "end" } }, outside("/use/functions/f/then")],
    [[{ a: { call: "f000" } }], chain(9), outside("/use/functions")],
  ];
  for (const [tasks, functions, expected] of rows) assert.deepEqual(await failure(run(tasks, { functions })), expected);
});

test("functions that call each other many times stay within the task limit", async () => {
  const functions = { a: { do: [] as unknown[] }, b: { do: [] as unknown[] }, c: set };
  for (let index = 0; index < 20; index++) {
    functions.a.do.push({ [`t${index}`]: { call: "b" } });
    functions.b.do.push({ [`t${index}`]: { call: "c" } });
  }
  const { code } = await failure(run([{ a: { call: "a" } }], { functions }));
  assert.equal(code, "unsupported_workflow_feature");
});

test("a workflow that calls functions cannot be observed", async () => {
  const observed = (tasks: unknown[]) => {
    const metadata = { owa: { nativeExtensions: [{ name: "langgraph.streams", version: "1.0.0", required: true }] } };
    const source = JSON.stringify({ document: { ...DOCUMENT, metadata }, do: tasks, use: { functions: { f: set } } });
    return executeLiteralWorkflow(source, {}, { onObservation: () => {} });
  };
  assert.deepEqual(await failure(observed([{ a: { call: "f" } }])), outside("/use/functions"));
  assert.deepEqual((await observed([{ a: set }])).output, { ok: true });
});
