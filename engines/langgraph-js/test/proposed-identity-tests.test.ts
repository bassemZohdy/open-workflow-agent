import assert from "node:assert/strict";
import { copyFile } from "node:fs/promises";
import test from "node:test";

import type { Json } from "../src/expressions.js";
import type { Invocation } from "../src/workflow-execution.js";
import { type Answer, scripted, serving } from "./http-server.js";
import { readFixture } from "./scripted-host.js";
import { during, execute, newFile, refused } from "./stored-runs.js";

/** `tests/contract/test_proposed_identity_tests.py` explains the fields and runs the same case in Python. */
type Request = [target: string, body: Json];
type Case = {
  test: string; id: string; workflow: object; workflows: object[]; input: object; parents: (string | null)[]; output: object;
  before: Request[]; after: Request[]; answers: number[]; operations: number[];
};

for (const recorded of await readFixture<Case[]>("proposed-identity-tests.json")) {
  test(`proposed test ${recorded.test}: ${recorded.id}`, { timeout: 60_000 }, async (context) => {
    const { id, workflow, workflows, input, parents, output, before, after, answers, operations } = recorded;
    const first = await newFile(context);
    const copies = [await newFile(context), await newFile(context)];
    const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: id, version: "1.0.0" }, ...workflow });
    const { seen, listener } = scripted([...answers, ...answers.slice(before.length)].map((status): Answer => ({ status, body: "{}" })));
    await serving(listener, async (port) => {
      const url = `http://127.0.0.1:${port}`;
      const started: Invocation[] = [];
      const options = (found: Invocation[]) => ({
        workflows: workflows.map((one) => JSON.stringify(one)), http: { allowedHosts: ["127.0.0.1"], allowPrivateAddresses: true },
        onInvocation: (invocation: Invocation) => { found.push(invocation); },
      });
      // The file is copied while the innermost workflow waits, and the process stops after that.
      let run: Promise<unknown>;
      await during(first, async (store) => {
        run = execute(store, source, options(started), { ...input, url }).catch((error: unknown) => error);
        while (seen.length < before.length) await new Promise((soon) => setTimeout(soon, 20));
        await new Promise((soon) => setTimeout(soon, 1_000)); // The answer is stored and the wait has begun.
      });
      assert.ok(refused("stopped")(await run!));
      for (const copy of copies) await copyFile(first, copy);

      const chain = started.map(({ invocationId }) => invocationId);
      assert.deepEqual(started.map(({ parentInvocationId }) => parentInvocationId), [null, ...chain.slice(0, -1)]);
      assert.deepEqual(started.map(({ parentTaskReference }) => parentTaskReference), parents);
      for (const copy of copies) {
        await during(copy, async (store) => {
          const found: Invocation[] = [];
          const result = await execute(store, source, options(found), { ...input, url });
          assert.deepEqual(JSON.parse(JSON.stringify(result.output)), { ...output, ids: chain.slice(1), url });
          assert.deepEqual(found, started);
        });
      }
      const sent = seen.map(({ target, body, operation }) => [target, body, operation]);
      assert.deepEqual(sent.map(([target, body]) => [target, body]), [...before, ...after, ...after]);
      assert.deepEqual(sent.slice(before.length, before.length + after.length), sent.slice(before.length + after.length));
      const keys = seen.slice(0, before.length + after.length).map(({ operation }) => operation);
      assert.deepEqual(keys.map((key) => [...new Set(keys)].indexOf(key)), operations);
      assert.ok(!keys.some((key) => chain.includes(key)));
    });
  });
}
