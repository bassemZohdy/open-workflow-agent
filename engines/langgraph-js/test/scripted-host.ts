import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";

import { type AgentTool, ModelCallError, ToolCallError, type WorkflowModel } from "../src/model-call.js";

export type ModelScript = { responses?: unknown[]; failures?: number; unresolved?: string };
export type ToolScript = Record<string, { results: unknown[]; failures?: number }>;

/** Shared fixtures write long repeated text as `{"$repeat": "y", "$times": 65528}`. */
function expand(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expand);
  if (typeof value !== "object" || value === null) return value;
  const { $repeat, $times } = value as { $repeat?: string; $times?: number };
  if ($repeat !== undefined && $times !== undefined) return $repeat.repeat($times);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)]));
}

export async function readFixture<T>(name: string): Promise<T> {
  return expand(JSON.parse(await readFile(new URL(`../../../../tests/fixtures/${name}`, import.meta.url), "utf8"))) as T;
}

export function scriptedModel(script: ModelScript, prompts: unknown[] = []): WorkflowModel {
  const responses = [...(script.responses ?? [])];
  let failures = script.failures ?? 0;
  return {
    async complete(prompt) {
      prompts.push(prompt);
      if (script.unresolved === "timeout") return new Promise(() => undefined);
      if (script.unresolved === "transport_failure") throw new Error("private provider detail");
      if (script.unresolved === "invalid_response") return Number.NaN;
      if (failures-- > 0) throw new ModelCallError("controlled fake model failure");
      assert.ok(responses.length > 0, "unexpected model call");
      return responses.shift();
    },
  };
}

export function scriptedTools(script: ToolScript = {}, calls: unknown[] = []): AgentTool[] {
  return Object.entries(structuredClone(script)).map(([name, tool]) => ({
    name,
    async invoke(request) {
      calls.push({ name, arguments: request });
      if ((tool.failures ?? 0) > 0) {
        tool.failures!--;
        throw new ToolCallError("controlled fake tool failure");
      }
      assert.ok(tool.results.length > 0, "unexpected tool call");
      return tool.results.shift();
    },
  }));
}

export type ActingPrompt = { act: string; after?: number; tool_results?: unknown };

/** A host that does what the prompt's `act` says. An answer or failure comes once `after` calls or tools are held. A held call or tool ends only some time after it is stopped. */
export function actingHost() {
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
  const model: WorkflowModel = {
    async complete(prompt, { signal }) {
      const { act, after, tool_results } = prompt as ActingPrompt;
      seen.calls.push(act);
      if (act === "answer" || act === "fail") while (seen.held < (after ?? 0)) await pause(1);
      if (act === "answer") return "answered";
      if (act === "fail") throw new ModelCallError("controlled failure");
      if (act === "hold" || (act === "ask-then-hold" && tool_results !== undefined)) await hold(signal, ModelCallError);
      return { content: "asking", tool_call: { name: "act", arguments: { held: act === "ask-held-tool" } } };
    },
  };
  const agentTools: AgentTool[] = [{ name: "act", async invoke(request, { signal }) {
    seen.toolCalls++;
    if ((request as { held: boolean }).held) await hold(signal, ToolCallError);
  } }];
  return { seen, options: { model, agentTools } };
}
