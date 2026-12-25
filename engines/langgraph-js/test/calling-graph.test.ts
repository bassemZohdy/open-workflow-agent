import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";

import { Annotation, END, getConfig, MemorySaver, START, StateGraph } from "@langchain/langgraph";

import { ModelCallError } from "../src/model-call.js";
import { executeLiteralWorkflow } from "../src/workflow-execution.js";

const AGENT = { call: "agent:1.0.0@default" };
const ASK = { tool_call: { name: "remember", arguments: {} } };

function workflow(tasks: unknown[]): string {
  return JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: "calling-graph", version: "1.0.0" }, do: tasks });
}

/** A host's own graph, which counts its runs in a saved conversation. */
function conversation() {
  const State = Annotation.Root({ turns: Annotation<string[]>({ reducer: (left, right) => left.concat(right), default: () => [] }) });
  const graph = new StateGraph(State).addNode("task_0", async () => ({ turns: ["turn"] }))
    .addEdge(START, "task_0").addEdge("task_0", END).compile({ checkpointer: new MemorySaver() });
  return async () => (await graph.invoke({ turns: [] }, { configurable: { thread_id: "conversation" } })).turns.length;
}

/** A host's graph with one node that runs `action`. */
function hostGraph(action: () => Promise<unknown>) {
  const saver = new MemorySaver();
  const State = Annotation.Root({ output: Annotation<unknown> });
  const graph = new StateGraph(State).addNode("step", async () => ({ output: await action() }))
    .addEdge(START, "step").addEdge("step", END).compile({ checkpointer: saver });
  return { graph, saver };
}

test("a graph that a host's tool or model runs keeps its own saved state", async () => {
  const useTool = conversation();
  const useModel = conversation();
  const turns: { tool: number; model: number }[] = [];
  for (let run = 0; run < 2; run++) {
    const answers = [ASK, "done"];
    await executeLiteralWorkflow(workflow([{ nested: { do: [{ t: AGENT }] } }]), {}, {
      model: { async complete() {
        turns.push({ tool: 0, model: await useModel() });
        return answers.shift();
      } },
      agentTools: [{ name: "remember", async invoke() { turns.push({ tool: await useTool(), model: 0 }); } }],
    });
  }
  assert.deepEqual(turns, [
    { tool: 0, model: 1 }, { tool: 1, model: 0 }, { tool: 0, model: 2 },
    { tool: 0, model: 3 }, { tool: 2, model: 0 }, { tool: 0, model: 4 },
  ]);
});

test("a graph that starts a run neither stores nor streams the run's state", async () => {
  const { graph, saver } = hostGraph(async () => (await executeLiteralWorkflow(
    workflow([{ a: { do: [{ b: { set: { private: "${ .q }" } } }] } }, { c: { set: { done: true } } }]), { q: 1 })).output);
  const config = { configurable: { thread_id: "host" } };
  const events: unknown[] = [];
  for await (const event of await graph.stream({}, { ...config, streamMode: ["values", "updates", "tasks"], subgraphs: true })) events.push(event);
  assert.ok(events.length > 0 && events.every((event) => (event as [string[]])[0].length === 0), JSON.stringify(events));
  assert.ok(!JSON.stringify(events).includes("private"));
  const namespaces = new Set<unknown>();
  for await (const saved of saver.list(config)) namespaces.add(saved.config.configurable?.checkpoint_ns);
  assert.deepEqual([...namespaces], [""]);
  assert.deepEqual((await graph.getState(config)).values, { output: { done: true } });
});

test("aborting the graph that started a run stops the run before its next step", async () => {
  const controller = new AbortController();
  let calls = 0;
  let run: Promise<unknown> | undefined;
  const { graph } = hostGraph(() => {
    run = executeLiteralWorkflow(workflow(["a", "b", "c"].map((name) => ({ [name]: { do: [{ t: { call: "llm:1.0.0@default" } }] } }))), {}, {
      model: { async complete() {
        if (++calls === 2) controller.abort();
        return "answer";
      } },
    });
    return run;
  });
  await assert.rejects(graph.invoke({}, { configurable: { thread_id: "host" }, signal: controller.signal }));
  await assert.rejects(run!, { code: "workflow_execution_error", message: "native JavaScript workflow execution failed" });
  assert.equal(calls, 2);
});

test("aborting the graph that started a run stops the run's current call", { timeout: 15_000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  let stopped = false;
  let run: Promise<unknown> | undefined;
  const { graph } = hostGraph(() => {
    run = executeLiteralWorkflow(workflow([{ a: { try: [{ t: AGENT }], catch: { do: [{ h: AGENT }] } } }]), {}, {
      model: { async complete(_, { signal }) {
        calls++;
        setImmediate(() => controller.abort());
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        await new Promise(setImmediate);
        stopped = true;
        return ASK;
      } },
      agentTools: [{ name: "remember", async invoke() { calls++; } }],
    });
    return run;
  });
  await assert.rejects(graph.invoke({}, { configurable: { thread_id: "host" }, signal: controller.signal }));
  await assert.rejects(run!, { code: "workflow_execution_error", message: "native JavaScript workflow execution failed" });
  assert.deepEqual({ calls, stopped }, { calls: 1, stopped: true });
});

test("a host's model and tool run in the context the host called from", async () => {
  const request = new AsyncLocalStorage<string>();
  const seen: unknown[] = [];
  const answers = [ASK, "done"];
  await request.run("request-1", () => executeLiteralWorkflow(workflow([{ t: AGENT }]), {}, {
    model: { async complete() {
      seen.push(request.getStore());
      return answers.shift();
    } },
    agentTools: [{ name: "remember", async invoke() { seen.push(request.getStore()); } }],
  }));
  assert.deepEqual(seen, ["request-1", "request-1", "request-1"]);
});

test("a listener a host adds to a call's signal runs outside the run's own graphs", { timeout: 15_000 }, async () => {
  const contexts: unknown[] = [];
  const call = (act: string) => ({ call: "llm:1.0.0@default", with: { act } });
  const run = (tasks: unknown[]) => executeLiteralWorkflow(workflow(tasks), {}, {
    modelTimeoutMs: 100,
    model: { async complete(prompt, { signal }) {
      if ((prompt as { act: string }).act === "fail") throw new ModelCallError("controlled failure");
      return new Promise((_, fail) => signal.addEventListener("abort", () => {
        contexts.push(getConfig());
        fail(new Error("stopped"));
      }));
    } },
  });
  await assert.rejects(run([{ t: call("hold") }]), { message: "model outcome remains unresolved" });
  await assert.rejects(run([{ f: { fork: { branches: [{ a: call("hold") }, { b: call("fail") }] } } }]), { message: "controlled failure" });
  assert.deepEqual(contexts, [undefined, undefined]);
});
