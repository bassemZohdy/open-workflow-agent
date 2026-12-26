import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { Json } from "../src/expressions.js";
import { ModelCallError } from "../src/model-call.js";
import type { WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, runSchedule, WorkflowExecutionError, type WorkflowOptions } from "../src/workflow-execution.js";
import { countingModel, definition, during, endings, failingAfter, LLM, newFile, refused } from "./stored-runs.js";

const SOON = { timeout: 30_000 };
const ask = (text: string) => ({ call: LLM, with: { ask: text } });
const named = (name: string, tasks: object[]) => JSON.stringify({ document: { dsl: "1.0.3", namespace: "lib", name, version: "1.0.0" }, do: tasks });
const start = (name: string, input?: unknown) => ({ run: { await: false, workflow: { namespace: "lib", name, version: "1.0.0", ...(input === undefined ? {} : { input }) } } });

type Ended = [string, unknown];

function host(store: WorkflowStore, workflows: string[], options: Partial<WorkflowOptions> = {}) {
  const ended: Ended[] = [];
  return { ended, options: (run: string): WorkflowOptions => ({
    workflows, onRun: (name, outcome) => { ended.push([name, "error" in outcome ? outcome.error.code : outcome.output]); }, ...options, storage: { store, run },
  }) };
}

async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await pause(5);
}

test("a detached child is a run of its own that goes on after its parent", SOON, async (context) => {
  await during(await newFile(context), async (store) => {
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    const { calls, model } = countingModel();
    const { ended, options } = host(store, [named("child", [{ q: ask("child") }, { s: { set: { got: "${ . }", id: "${ $workflow.id }", input: "${ $workflow.input }" } } }])], {
      model: { complete: async (prompt: Json, options: { signal: AbortSignal }) => {
        await held;
        return model.complete(prompt, options);
      } },
    });
    const source = definition([{ c: { "input": { from: { value: "${ .n }" } }, ...start("child", { only: "child ${ .value }" }), output: { as: { out: "${ . }" } } } }]);
    // The output is the input of the task, not what the child got or gave.
    assert.deepEqual((await executeLiteralWorkflow(source, { n: 1 }, options("p"))).output, { out: { value: 1 } });
    const [child] = store.unfinished();
    assert.deepEqual([store.unfinished().length, child.parent, child.input], [1, "p", { only: "child 1" }]);
    assert.deepEqual([ended, calls], [[], []]);
    release();
    await until(() => ended.length === 1);
    assert.deepEqual(ended, [[child.run, { got: { said: { ask: "child" } }, id: child.run, input: child.input }]]);
    assert.deepEqual(store.unfinished(), []);
    // The same call gives the same result and starts no other child.
    assert.deepEqual((await executeLiteralWorkflow(source, { n: 1 }, options("p"))).output, { out: { value: 1 } });
    await pause(50);
    assert.equal(calls.length, 1);
  });
});

test("neither ends with the other", SOON, async (context) => {
  await during(await newFile(context), async (store) => {
    const { calls, model } = countingModel();
    const failing = { complete: async (prompt: Json, options: { signal: AbortSignal }) => {
      if ((prompt as { ask: string }).ask === "bad") throw new ModelCallError("controlled failure");
      return model.complete(prompt, options);
    } };
    const slow = [{ w: { wait: { milliseconds: 300 } } }, { q: ask("late") }];
    const { ended, options } = host(store, [named("bad", [{ q: ask("bad") }]), named("slow", slow)], { model: failing });

    // A child that fails is no problem of its parent.
    const tasks = [{ c: start("bad") }, { w: { wait: { milliseconds: 100 } } }, { s: { set: { done: true } } }];
    assert.deepEqual((await executeLiteralWorkflow(definition(tasks), {}, options("1"))).output, { done: true });
    assert.deepEqual(ended.map(([, outcome]) => outcome), ["model_error"]);

    // A parent that fails, ends in time or is cancelled leaves its child alone.
    const failed = definition([{ c: start("slow") }, { r: { raise: { error: { type: "https://example.com/errors/x", status: 500 } } } }]);
    await assert.rejects(executeLiteralWorkflow(failed, {}, options("2")), WorkflowExecutionError);
    const late = definition([{ c: start("slow") }, { w: { wait: { seconds: 20 } } }], { timeout: { after: { milliseconds: 100 } } });
    await assert.rejects(executeLiteralWorkflow(late, {}, options("3")), { message: "workflow timed out" });
    const cancelled = executeLiteralWorkflow(definition([{ c: start("slow") }, { w: { wait: { seconds: 20 } } }]), {}, options("4"));
    await until(() => store.unfinished().some(({ parent }) => parent === "4"));
    store.cancel("4");
    await assert.rejects(cancelled, { code: "invocation_cancelled" });
    await until(() => ended.length === 4);
    assert.deepEqual([ended.slice(1).map(([, outcome]) => outcome), calls.length], [Array(3).fill({ said: { ask: "late" } }), 3]);

    // A child can be cancelled by its own name.
    await executeLiteralWorkflow(definition([{ c: start("slow") }]), {}, options("5"));
    assert.equal(store.cancel(store.unfinished()[0].run), true);
    await until(() => ended.length === 5);
    assert.deepEqual([ended[4][1], calls.length], ["invocation_cancelled", 3]);
  });
});

test("a child that did not end continues in another process", SOON, async (context) => {
  const file = await newFile(context);
  const child = named("child", [{ q: ask("first") }, { w: { wait: { milliseconds: 500 } } }, { again: { ...ask("second") } }, { more: start("last", { from: "child" }) }]);
  const workflows = [child, named("last", [{ q: ask("last") }])];
  const { calls, model } = countingModel();
  await during(file, async (store) => {
    await executeLiteralWorkflow(definition([{ c: start("child") }]), { n: 1 }, host(store, workflows, { model }).options("p"));
    await until(() => calls.length === 1);
    await pause(50);
  });
  await during(file, async (store) => {
    const { ended, options } = host(store, workflows, { model });
    const [left] = store.unfinished();
    assert.equal(store.unfinished().length, 1);
    await assert.rejects(executeLiteralWorkflow(left.workflow, { other: 1 }, options(left.run)), refused("conflict"));
    const { output } = await executeLiteralWorkflow(left.workflow, left.input, options(left.run));
    assert.deepEqual(output, { said: { ask: "second" } });
    await until(() => ended.length === 1);
    assert.deepEqual(ended[0][1], { said: { ask: "last" } });
    assert.deepEqual(calls, [{ ask: "first" }, { ask: "second" }, { ask: "last" }]);
  });
});

test("children of a run that nothing waits for count together, and at most 16 go on at once", SOON, async (context) => {
  await during(await newFile(context), async (store) => {
    let [active, most, calls] = [0, 0, 0];
    const model = { complete: async () => {
      calls++;
      most = Math.max(most, ++active);
      await pause(20);
      active--;
      return null;
    } };
    const many = { for: { each: "i", in: "${ [range(40)] }" }, do: [{ c: start("child") }] };
    const { ended, options } = host(store, [named("child", [{ q: ask("x") }])], { model });
    await executeLiteralWorkflow(definition([{ many }]), {}, options("p"));
    await until(() => ended.length === 40);
    assert.deepEqual([most, calls, store.unfinished()], [16, 40, []]);
  });
  // Each starts the next one, so without a limit this would never end.
  await during(await newFile(context), async (store) => {
    const { ended, options } = host(store, [named("endless", [{ c: start("endless") }])]);
    await executeLiteralWorkflow(definition([{ c: start("endless") }]), {}, options("p"));
    await until(() => ended.some(([, outcome]) => outcome === "workflow_execution_error"));
    await pause(50);
    assert.equal(ended.length, 32);
  });
  // Two each time: 2 + 4 + 8 and so on, up to 1,000 in all.
  await during(await newFile(context), async (store) => {
    const { ended, options } = host(store, [named("two", [{ a: start("two") }, { b: start("two") }])]);
    await executeLiteralWorkflow(definition([{ c: start("two") }]), {}, options("p"));
    await until(() => ended.length === 1000);
    await pause(50);
    assert.equal(ended.length, 1000);
    assert.deepEqual(store.unfinished(), []);
  });
});

test("runs of a schedule can start children", SOON, async (context) => {
  await during(await newFile(context), async (store) => {
    const { calls, model } = countingModel();
    const { ended, options } = host(store, [named("child", [{ w: { wait: { milliseconds: 200 } } }, { q: ask("child") }])], { model });
    const { storage: _, ...rest } = options("");
    const schedule = runSchedule(definition([{ c: start("child") }], { schedule: { after: { milliseconds: 50 } } }), { n: 1 }, { ...rest, storage: { store, schedule: "s" } });
    await until(() => ended.some(([run]) => run === "s/1"));
    const { run, parent } = store.unfinished()[0];
    assert.equal(parent, "s/1");
    store.cancelSchedule("s");
    await schedule;
    await until(() => ended.some(([name]) => name === run));
    assert.ok(calls.length >= 1);
    await until(() => store.unfinished().length === 0);
  });
});

test("only a stored run can start a child without waiting for it", async () => {
  const source = definition([{ c: start("child") }]);
  await assert.rejects(executeLiteralWorkflow(source, {}, { workflows: [named("child", [{ s: { set: { x: 1 } } }])] }), { code: "unsupported_workflow_feature", reference: "/do/0/c/run/await" });
});

test("whenever the storage stops, one child is started and ends", { timeout: 60_000 }, async (context) => {
  const workflows = [named("child", [{ s: { set: { done: true } } }])];
  const source = definition([{ a: { set: { n: 1 } } }, { c: start("child") }, { b: { set: { n: "${ .n + 1 }" } } }]);
  for (let writes = 0, stopped = true; stopped; writes++) {
    const file = await newFile(context);
    stopped = false;
    await failingAfter(writes, () => during(file, async (store) => {
      const { ended, options } = host(store, workflows);
      await executeLiteralWorkflow(source, {}, options("p"));
      const until = Date.now() + 200;
      while (ended.length === 0 && Date.now() < until) await pause(1);
      stopped = ended.length === 0;
    })).catch((error: unknown) => {
      assert.ok(refused("failed")(error), String(error));
      stopped = true;
    });
    await during(file, async (store) => {
      const { ended, options } = host(store, workflows);
      assert.deepEqual((await executeLiteralWorkflow(source, {}, options("p"))).output, { n: 2 });
      for (const { run, workflow, input } of store.unfinished()) {
        await executeLiteralWorkflow(workflow, input, options(run)).catch((error: unknown) => assert.ok(refused("in_use")(error)));
      }
      await until(() => store.unfinished().length === 0);
      assert.ok(ended.length <= 1);
    });
    const runs = endings(file);
    assert.deepEqual([runs.length, runs.map(([, ending]) => ending)], [2, ["output", "output"]], `after ${writes} writes`);
  }
});
