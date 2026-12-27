import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { A2A_METHODS, callA2a } from "./a2a-call.js";
import type { Json } from "./expressions.js";
import { admitHttp, type HttpPolicy, isObject, type JsonObject } from "./http-call.js";
import { callMcp, MCP_METHODS } from "./mcp-call.js";
import { type AgentTool, ToolCallError } from "./model-call.js";
import { callOpenApi } from "./openapi-call.js";

/** Calls each protocol and what a model may write of its arguments. The rest is for the host alone. */
const PROTOCOLS = {
  mcp: { call: callMcp, writable: ["method", "parameters"] },
  a2a: { call: callA2a, writable: ["method", "parameters"] },
  openapi: { call: callOpenApi, writable: ["parameters"] },
} as const;

/** `with` is what a workflow task would have for the same `call`. */
export type ProtocolTool = Readonly<{ name: string; call: keyof typeof PROTOCOLS; with: Readonly<Record<string, unknown>> }>;

/**
 * Tools for `agentTools` that call MCP servers, A2A agents or OpenAPI operations. The host says where a
 * tool leads and with which headers. The model can only add what the host left open: the `parameters`,
 * and the `method` of MCP and A2A. As in core, it names an A2A method as the protocol does, and leaves it out to
 * send a message.
 */
export function protocolTools(policy: HttpPolicy, tools: readonly ProtocolTool[]): AgentTool[] {
  const host = admitHttp(policy);
  if (host === undefined) throw new RangeError("protocol tools need the hosts that they may reach");
  return tools.map(({ name, call, with: supplied }) => {
    if (typeof call !== "string" || !Object.hasOwn(PROTOCOLS, call) || !isObject(supplied as Json)) throw new RangeError("a protocol tool needs a known call and its arguments");
    const protocol = PROTOCOLS[call];
    // A copy, so that a later change of the host's object has no effect on a run.
    const fixed = JSON.parse(JSON.stringify(supplied)) as JsonObject;
    const invoke: AgentTool["invoke"] = async (request, { signal }) => {
      if (!isObject(request)) throw new ToolCallError("role protocol tool requires a bounded object");
      const asked = { ...request };
      if (call !== "openapi" && Object.hasOwn(asked, "method")) {
        const method = call === "mcp" ? MCP_METHODS.has(asked.method) && asked.method : A2A_METHODS.get(asked.method);
        if (typeof method !== "string") throw new ToolCallError(`role ${call.toUpperCase()} tool method/version is invalid`);
        asked.method = method;
      }
      for (const [key, value] of Object.entries(asked)) {
        if (Object.hasOwn(fixed, key) ? !isDeepStrictEqual(value, fixed[key]) : !(protocol.writable as readonly string[]).includes(key)) {
          throw new ToolCallError("agent tool input cannot replace its deployment routing");
        }
      }
      const operation = createHash("sha256").update(randomUUID()).digest("hex");
      return protocol.call(host, { ...(call === "a2a" ? { method: "message/send" } : {}), ...asked, ...fixed }, operation, signal, () => {});
    };
    return { name, invoke };
  });
}
