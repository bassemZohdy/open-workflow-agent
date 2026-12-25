import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { ModelCallError, ToolCallError } from "../src/model-call.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

type Fixture = {
  id: string; tasks: unknown[]; input: unknown; calls: string[]; cancelled: number; toolCalls?: number;
  output?: unknown; error?: unknown;
};
type Prompt = { act: string; after: number; tool_results?: unknown };

const fixtures = JSON.parse(await readFile(new URL("../../../../tests/fixtures/javascript-fork-failure.json", import.meta.url), "utf8")) as Fixture[];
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

/** Does what the prompt's `act` says. A held call or tool ends only some time after it is stopped. */
function actingHost() {
  const seen = { calls: [] as string[], toolCalls: 0, held: 0, cancelled: 0 };
  const hold = (signal: AbortSignal, Failure: typeof ModelCallError | typeof ToolCallError) => {
    seen.held++;
    return new Promise<never>((_, fail) => signal.addEventListener("abort", () => {
      void pause(20).then(() => {
        seen.cancelled++;
        fail(new Failure("stopped by the run"));
      });
    }));
  };
  const options = {
    model: { async complete(prompt: unknown, { signal }: { signal: AbortSignal }) {
      const { act, after, tool_results } = prompt as Prompt;
      seen.calls.push(act);
      if (act === "answer") return "answered";
      if (act === "fail") {
        while (seen.held < after) await pause(1);
        throw new ModelCallError("controlled failure");
      }
      if (act === "hold" || tool_results !== undefined) await hold(signal, ModelCallError);
      return { tool_call: { name: "act", arguments: { held: act === "ask-held-tool" } } };
    } },
    agentTools: [{ name: "act", async invoke(request: unknown, { signal }: { signal: AbortSignal }) {
      seen.toolCalls++;
      if ((request as { held: boolean }).held) await hold(signal, ToolCallError);
    } }],
  };
  return { seen, options };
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
        if ((prompt as Prompt).act === "fail") throw new ModelCallError("controlled failure");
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
        const { act } = prompt as Prompt;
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
