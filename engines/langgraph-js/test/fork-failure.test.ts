import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { ModelCallError } from "../src/model-call.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";
import { actingHost, type ActingPrompt, readFixture } from "./scripted-host.js";

type Fixture = {
  id: string; tasks: unknown[]; input: unknown; calls: string[]; cancelled: number; toolCalls?: number;
  output?: unknown; error?: unknown;
};

const fixtures = await readFixture<Fixture[]>("javascript-fork-failure.json");
const LLM = "llm:1.0.0@default";
const AGENT = "agent:1.0.0@default";
// A run that does not stop its calls waits for their time limit, which is longer than this.
const SOON = { timeout: 15_000 };

function workflow(tasks: unknown[]): string {
  return JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "fork-failure", version: "1.0.0" }, do: tasks });
}

function fork(...branches: unknown[]): unknown[] {
  return [{ f: { fork: { branches: branches.map((branch, index) => ({ [`b${index}`]: branch })) } } }];
}

for (const fixture of fixtures) {
  test(`fork failure fixture: ${fixture.id}`, SOON, async () => {
    const { seen, options } = actingHost();
    const run = executeLiteralWorkflow(workflow(fixture.tasks), fixture.input, options);
    if (fixture.error === undefined) {
      assert.deepEqual(await run, { status: "completed", output: fixture.output });
    } else {
      await assert.rejects(run, (error) => {
        assert.ok(error instanceof WorkflowExecutionError);
        assert.deepEqual(error.asDict(), fixture.error);
        return true;
      });
    }
    // Branches start together, so the order of their calls is not part of the contract.
    assert.deepEqual(seen.calls.sort(), fixture.calls);
    assert.equal(seen.toolCalls, fixture.toolCalls ?? 0);
    assert.equal(seen.cancelled, fixture.cancelled);
  });
}

test("a stopped call that ignores its signal ends at its time limit without changing the failure", SOON, async () => {
  const never = { call: LLM, with: { act: "never" } };
  const fail = { call: LLM, with: { act: "fail" } };
  for (const [branches, at] of [[[fail, never], 0], [[never, fail], 1]] as const) {
    const signals: AbortSignal[] = [];
    await assert.rejects(executeLiteralWorkflow(workflow(fork(...branches)), {}, {
      modelTimeoutMs: 200,
      model: { async complete(prompt, { signal }) {
        if ((prompt as ActingPrompt).act === "fail") throw new ModelCallError("controlled failure");
        signals.push(signal);
        return new Promise(() => undefined);
      } },
    }), (error) => {
      assert.ok(error instanceof WorkflowExecutionError);
      assert.deepEqual(error.asDict(), {
        code: "model_error", message: "controlled failure", details: { instance: `/do/0/f/fork/branches/${at}/b${at}` },
      });
      return true;
    });
    assert.deepEqual(signals.map((signal) => signal.aborted), [true]);
  }
});

test("nothing follows from an answer that arrives after the call was stopped", SOON, async () => {
  const request = { tool_call: { name: "act", arguments: {} } };
  for (const [sibling, late] of [
    [{ call: AGENT, with: { act: "late" } }, request],
    [{ do: [{ a: { call: LLM, with: { act: "late" } } }, { b: { call: LLM, with: { act: "next" } } }] }, "late answer"],
    [{ try: [{ a: { call: LLM, with: { act: "late" } } }], catch: { do: [{ b: { call: LLM, with: { act: "next" } } }] } }, Number.NaN],
  ]) {
    const calls: string[] = [];
    let waiting = false;
    await assert.rejects(executeLiteralWorkflow(workflow(fork(sibling, { call: LLM, with: { act: "fail" } })), {}, {
      model: { async complete(prompt, { signal }) {
        const { act } = prompt as ActingPrompt;
        calls.push(act);
        if (act === "fail") {
          while (!waiting) await pause(1);
          throw new ModelCallError("controlled failure");
        }
        return new Promise((answer) => {
          signal.addEventListener("abort", () => answer(late));
          waiting = true;
        });
      } },
      agentTools: [{ name: "act", async invoke() { calls.push("tool"); } }],
    }), { code: "model_error", message: "controlled failure" });
    assert.deepEqual(calls.sort(), ["fail", "late"]);
  }
});

test("a stopped branch takes no more steps from the limit that all branches share", SOON, async () => {
  const steps = (count: number) => ({ for: { in: `\${ [range(${count})] }` }, do: [{ s: { set: { done: true } } }] });
  const fail = { call: LLM, with: { act: "fail" } };
  const { options } = actingHost();
  const caught = workflow([{ t: { try: fork(steps(300), fail), catch: { do: [{ h: { set: { handled: true } } }] } } }, { more: steps(300) }]);
  assert.deepEqual(await executeLiteralWorkflow(caught, {}, options), { status: "completed", output: { done: true } });
  await assert.rejects(executeLiteralWorkflow(workflow(fork(steps(300), steps(300))), {}, options), { message: "workflow step limit exceeded" });
});

test("a branch that fails while another ends the workflow gives one of the two outcomes", SOON, async () => {
  const ends = { try: [{ r: { call: LLM, with: { act: "refuse" } } }], catch: { do: [{ h: { call: LLM, with: { act: "handle" } } }], then: "end" } };
  const seen = new Set<string>();
  // The failure follows the end of the handler by a growing number of turns.
  for (let turns = 0; turns < 60; turns++) {
    let handled = () => {};
    const handling = new Promise<void>((resolve) => { handled = resolve; });
    seen.add(await executeLiteralWorkflow(workflow(fork(ends, { call: LLM, with: { act: "fail" } })), {}, {
      model: { async complete(prompt) {
        const { act } = prompt as ActingPrompt;
        if (act === "handle") {
          handled();
          return "ended";
        }
        if (act === "fail") {
          await handling;
          for (let turn = 0; turn < turns; turn++) await Promise.resolve();
        }
        throw new ModelCallError(act);
      } },
    }).then(({ output }) => String(output), (error: Error) => error.message));
  }
  assert.deepEqual([...seen].sort(), ["ended", "fail"]);
});

const race = (...branches: unknown[]) => [{ f: { fork: { compete: true, branches: branches.map((branch, index) => ({ [`b${index}`]: branch })) } } }];

test("a race waits for a stopped call that ignores its signal, but the winner stays", SOON, async () => {
  let ended = false;
  const { output } = await executeLiteralWorkflow(workflow(race({ call: LLM, with: { act: "late" } }, { call: LLM, with: { act: "win" } })), {}, {
    model: { async complete(prompt) {
      if ((prompt as ActingPrompt).act === "win") return "won";
      await pause(150);
      ended = true;
      return "late";
    } },
  });
  assert.deepEqual([output, ended], ["won", true]);
});

test("a winner whose outcome is unknown fails the whole run", SOON, async () => {
  const lost = { try: race({ call: LLM, with: { act: "lost" } }, { call: LLM, with: { act: "hold" } }), catch: { do: [{ h: { set: { handled: true } } }] } };
  const { seen, options } = actingHost();
  const { complete } = options.model;
  await assert.rejects(executeLiteralWorkflow(workflow([{ t: lost }]), {}, { model: { async complete(prompt, given) {
    if ((prompt as ActingPrompt).act !== "lost") return complete(prompt, given);
    while (seen.held === 0) await pause(1);
    throw new Error("private provider detail");
  } } }), (error) => error instanceof WorkflowExecutionError && !JSON.stringify(error.asDict()).includes("private"));
  assert.equal(seen.cancelled, 1);
});

test("a branch that ends the workflow while another one wins gives one of the two outcomes", SOON, async () => {
  const seen = new Set<string>();
  // The branch that ends the workflow answers a growing number of turns after the other one.
  for (let turns = 0; turns < 30; turns++) {
    const ends = { call: LLM, with: { act: "end" }, then: "end" };
    const { output } = await executeLiteralWorkflow(workflow([...race({ call: LLM, with: { act: "win" } }, ends), { after: { set: "${ \"after \" + . }" } }]), {}, {
      model: { async complete(prompt) {
        const { act } = prompt as ActingPrompt;
        for (let turn = 0; act === "end" && turn < turns; turn++) await new Promise(setImmediate);
        return act;
      } },
    });
    seen.add(String(output));
  }
  assert.deepEqual([...seen].sort(), ["after win", "end"]);
});
