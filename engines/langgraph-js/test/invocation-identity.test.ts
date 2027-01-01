import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { Json } from "../src/expressions.js";
import { sourceJson } from "../src/json-text.js";
import { executeLiteralWorkflow, runSchedule, type Invocation, type WorkflowOptions } from "../src/workflow-execution.js";
import { countingModel, definition, during, interrupt, LLM, newFile, refused } from "./stored-runs.js";

type Expected = { invocation_id: number; session_id: string | null; user_id: string | null; workflow_name: string; workflow_version: string; workflow_fingerprint: string; parent_invocation_id: number | null; parent_task_reference: string | null };
type Case = { id: string; workflow: Json; workflows?: Json[]; session?: string; user?: string; output_id: number; invocations: Expected[] };
const cases = JSON.parse(await readFile(new URL("../../../../tests/fixtures/invocation-identity.json", import.meta.url), "utf8")) as {
  fingerprints: { id: string; workflow?: string; schemas?: Record<string, string>; functions?: Record<string, string>; fingerprint: string }[]; invocations: Case[];
};

/** Runs a workflow and gives the identities that it reports. */
async function identities(source: string | undefined, options: WorkflowOptions = {}): Promise<{ found: Invocation[]; output?: Json; error?: unknown }> {
  const found: Invocation[] = [];
  const running = executeLiteralWorkflow(source, {}, { ...options, onInvocation: (invocation) => { found.push(invocation); } });
  return running.then(({ output }) => ({ found, output }), (error: unknown) => ({ found, error }));
}

for (const fixture of cases.fingerprints) {
  test(`the fingerprint is core's: ${fixture.id}`, async () => {
    const { found, error } = await identities(fixture.workflow, { schemas: fixture.schemas, catalogFunctions: fixture.functions, http: { allowedHosts: ["s.test"] }, model: countingModel().model });
    assert.deepEqual([found.map(({ workflowFingerprint }) => workflowFingerprint), found.length === 1 ? undefined : error], [[fixture.fingerprint], undefined]);
  });
}

for (const fixture of cases.invocations) {
  test(`the invocations are core's: ${fixture.id}`, async (context) => {
    await during(await newFile(context), async (store) => {
      let end = () => {};
      const ended = JSON.stringify(fixture.workflow).includes('"await":false') ? new Promise<void>((done) => { end = done; }) : undefined;
      const { found, output } = await identities(JSON.stringify(fixture.workflow), {
        workflows: fixture.workflows?.map((workflow) => JSON.stringify(workflow)), session: fixture.session, user: fixture.user, storage: { store, run: "r" }, onRun: () => end(),
      });
      await ended;
      const places = new Map(found.map(({ invocationId }, index) => [invocationId, index]));
      // Every ID is new, those of the sessions too.
      assert.equal(new Set(found.flatMap(({ invocationId, sessionId }) => [invocationId, sessionId])).size, 2 * found.length);
      assert.deepEqual(found.map((one): Expected => ({
        invocation_id: places.get(one.invocationId)!, session_id: one.sessionId === fixture.session ? one.sessionId : null, user_id: one.userId,
        workflow_name: one.workflowName, workflow_version: one.workflowVersion, workflow_fingerprint: one.workflowFingerprint,
        parent_invocation_id: one.parentInvocationId === null ? null : places.get(one.parentInvocationId)!, parent_task_reference: one.parentTaskReference,
      })), fixture.invocations);
      assert.equal(places.get((output as { id: string }).id), fixture.output_id);
    });
  });
}

test("numbers have core's text", () => {
  for (const [value, text] of [
    [1, "1.0"], [1n, "1"], [-0, "-0.0"], [0, "0.0"], [1e15, "1000000000000000.0"], [1e16, "1e+16"], [1.25e16, "1.25e+16"], [1e-4, "0.0001"], [1e-5, "1e-05"], [1.5e-7, "1.5e-07"],
    [5e-324, "5e-324"], [1e100, "1e+100"], [-123.5, "-123.5"], [10n ** 30n, `1${"0".repeat(30)}`],
  ] as const) assert.equal(sourceJson(value), text);
});

test("a stored run keeps its identity", { timeout: 30_000 }, async (context) => {
  const path = await newFile(context);
  const child = JSON.stringify({ document: { dsl: "1.0.3", namespace: "lib", name: "child", version: "1.0.0" }, do: [{ q: { call: LLM, with: { ask: "a" } } }, { w: { wait: { seconds: 1 } } }] });
  const source = definition([{ c: { run: { workflow: { namespace: "lib", name: "child", version: "1.0.0" } } } }]);
  const first: Invocation[] = [];
  await interrupt(path, source, { workflows: [child], session: "s", user: "u", onInvocation: (invocation) => { first.push(invocation); } });
  assert.deepEqual(first.map(({ userId, sessionId }) => [userId, sessionId === "s"]), [["u", true], ["u", false]]);
  await during(path, async (store) => {
    const { model } = countingModel();
    const options: WorkflowOptions = { workflows: [child], storage: { store, run: "r" }, model };
    // A run belongs to one session and one user. Nothing is reported for a call that is refused.
    for (const other of [{ session: "t" }, { user: "t" }]) {
      const { found, error } = await identities(source, { ...options, ...other });
      assert.deepEqual(found, []);
      assert.ok(refused("conflict")(error));
    }
    // The call that goes on need not repeat them.
    const second = await identities(source, options);
    assert.deepEqual([second.error, second.found], [undefined, first]);
    // A run that has ended starts nothing, so only its own identity is reported.
    assert.deepEqual((await identities(source, { ...options, session: "s", user: "u" })).found, first.slice(0, 1));
  });
});

test("runs of a schedule have identities of their own", { timeout: 30_000 }, async (context) => {
  await during(await newFile(context), async (store) => {
    const found: Invocation[] = [];
    const source = JSON.stringify({ ...JSON.parse(definition([{ s: { set: { x: 1 } } }])), schedule: { after: { milliseconds: 1 } } });
    await runSchedule(source, {}, { storage: { store, schedule: "d" }, onInvocation: (invocation) => {
      if (found.push(invocation) === 2) store.cancelSchedule("d");
    } });
    assert.equal(found.length, 2);
    assert.deepEqual([found[0].userId, found[0].parentInvocationId], [null, null]);
    assert.equal(new Set(found.flatMap(({ invocationId, sessionId }) => [invocationId, sessionId])).size, 4);
  });
});

test("what the observer throws is ignored, and a session or user must be usable", async () => {
  const source = definition([{ s: { set: { x: 1 } } }]);
  assert.deepEqual((await executeLiteralWorkflow(source, {}, { onInvocation: () => { throw new Error("observer"); } })).output, { x: 1 });
  for (const field of ["session", "user"]) {
    await assert.rejects(executeLiteralWorkflow(source, {}, { [field]: "" }), TypeError);
    await assert.rejects(executeLiteralWorkflow(source, {}, { [field]: "\ud800" }), TypeError);
    await assert.rejects(executeLiteralWorkflow(source, {}, { [field]: 1 as never }), TypeError);
    await assert.rejects(executeLiteralWorkflow(source, {}, { [field]: "é".repeat(129) }), RangeError);
    assert.deepEqual((await executeLiteralWorkflow(source, {}, { [field]: "é".repeat(128) })).output, { x: 1 });
  }
});
