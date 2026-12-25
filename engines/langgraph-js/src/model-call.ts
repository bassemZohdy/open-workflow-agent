import type { Json } from "./expressions.js";

/** A model supplied by the host. This package ships no provider client and reads no credentials. */
export interface WorkflowModel {
  /** `signal` aborts when the call's time limit passes. */
  complete(prompt: Json, options: Readonly<{ signal: AbortSignal }>): Promise<unknown>;
}

/**
 * A known model failure, which a workflow may catch. The message becomes the public error message,
 * so a model must not put credentials or provider response text in it.
 */
export class ModelCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelCallError";
  }
}

/** The model may have acted but gave no usable answer, so a workflow must not catch and repeat it. */
export class ModelOutcomeUnknown extends Error {
  constructor(readonly reason: "timeout" | "transport_failure" | "invalid_response") {
    super(reason === "invalid_response" ? "model returned an unusable outcome" : "model outcome remains unresolved");
    this.name = "ModelOutcomeUnknown";
  }
}

/** Core's default completion time limit and the most it lets a deployment choose. */
export const DEFAULT_MODEL_TIMEOUT_MS = 30_000;
export const MAX_MODEL_TIMEOUT_MS = 120_000;

/** Text that cannot be encoded as UTF-8 would change silently when stored or sent on. */
function wellFormed(value: Json): boolean {
  if (typeof value === "string") return Buffer.from(value, "utf8").toString("utf8") === value;
  if (value === null || typeof value !== "object") return true;
  return Array.isArray(value) ? value.every(wellFormed)
    : Object.entries(value).every(([key, item]) => wellFormed(key) && wellFormed(item));
}

/** Core's default agent instruction. */
export const DEFAULT_AGENT_INSTRUCTION = "You are a helpful assistant.";
export const MAX_AGENT_INSTRUCTION_BYTES = 65_536;
const MAX_TOOL_NAME_BYTES = 128;

const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The host's instruction and tool list replace any the workflow supplies. No tools exist here yet. */
export function agentPrompt(payload: Json, instruction: string): Json {
  return { ...(isObject(payload) ? payload : { input: payload }), instruction, tools: [] };
}

/** Name of the first tool the agent's answer asks for, or `undefined` when the answer is final. */
export function requestedTool(answer: Json): string | undefined {
  if (!isObject(answer)) return undefined;
  const request = isObject(answer.tool_call) ? answer.tool_call
    : Array.isArray(answer.tool_calls) ? answer.tool_calls.find(isObject) : undefined;
  if (request === undefined) return undefined;
  const name = request.name;
  if (typeof name !== "string" || name === "" || Buffer.byteLength(name, "utf8") > MAX_TOOL_NAME_BYTES) {
    throw new ModelOutcomeUnknown("invalid_response");
  }
  return name;
}

/** `admit` checks and copies the untrusted response; it throws when the response is not bounded JSON. */
export async function completeModel(
  model: WorkflowModel, prompt: Json, timeoutMs: number, admit: (value: unknown) => Json,
): Promise<Json> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      // Settle first: a model that rejects on abort must not change the reported reason.
      fail(new ModelOutcomeUnknown("timeout"));
      controller.abort();
    }, timeoutMs);
  });
  let response: unknown;
  try {
    const pending = (async () => model.complete(structuredClone(prompt), { signal: controller.signal }))();
    response = await Promise.race([pending, expired]);
  } catch (error) {
    if (error instanceof ModelCallError || error instanceof ModelOutcomeUnknown) throw error;
    // The original message may hold provider details, so it is dropped.
    throw new ModelOutcomeUnknown("transport_failure");
  } finally {
    clearTimeout(timer);
  }
  let value: Json;
  try {
    value = admit(response);
  } catch {
    throw new ModelOutcomeUnknown("invalid_response");
  }
  if (!wellFormed(value)) throw new ModelOutcomeUnknown("invalid_response");
  return value;
}
