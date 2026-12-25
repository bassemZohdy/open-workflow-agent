import { createServer, type RequestListener } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";

import type { HttpPolicy } from "../src/http-call.js";
import { selfSigned } from "./certificate.js";

export type Answer = { status?: number; headers?: Record<string, string>; body?: string; base64?: string; json?: unknown; delayMs?: number; echo?: boolean };
export type Seen = { method: string; target: string; headers: Record<string, string>; operation: string; sameOperation: boolean; body: unknown };

const RECORDED = ["accept", "authorization", "content-type", "cookie", "x-one", "x-sent", "mcp-protocol-version", "mcp-method", "mcp-name", "a2a-version"];

/** The `messageId` that an A2A call makes from the key of the operation. */
const MADE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Runs `use` with the port of a local server, which uses TLS if it gets a certificate. */
export async function serving<T>(listener: RequestListener, use: (port: number) => Promise<T>, identity?: { key: string; cert: string }): Promise<T> {
  const server = identity === undefined ? createServer(listener) : createSecureServer(identity, listener);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    return await use((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
}

/** Port 0 stands for the port of the server. */
const withPort = (value: unknown, port: number) => JSON.stringify(value).replace(/(127\.0\.0\.1|localhost):0\b/g, `$1:${port}`);

/** Gives the answers in order and records the requests, as `tests/contract/scripted_http_server.py` does. */
export function scripted(answers: readonly Answer[]): { seen: Seen[]; listener: RequestListener } {
  const seen: Seen[] = [];
  return {
    seen,
    listener(request, response) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => {
        const { status = 200, headers = {}, body = "", base64, json, delayMs = 0, echo = false } = answers[Math.min(seen.length, answers.length - 1)];
        const text = Buffer.concat(chunks).toString("utf8");
        const operation = String(request.headers["idempotency-key"]);
        const asked = {
          method: request.method!, target: request.url!,
          headers: Object.fromEntries(RECORDED.filter((name) => name in request.headers).map((name) => [name, String(request.headers[name])])),
          body: (text === "" ? null : JSON.parse(text)) as { id?: unknown } | null,
        };
        const id = JSON.stringify(asked.body?.id ?? null);
        if (asked.body?.id === operation) asked.body.id = "@id";
        const { params } = (asked.body ?? {}) as { params?: { message?: { messageId?: unknown } } };
        if (MADE_ID.test(String(params?.message?.messageId))) params!.message!.messageId = "@messageId";
        const filled = (content: string) => content.replaceAll('"@id"', () => id).replaceAll('"@request"', () => JSON.stringify(asked));
        seen.push({ ...asked, operation, sameOperation: request.headers["x-owa-operation-id"] === request.headers["idempotency-key"] });
        const content = echo ? JSON.stringify(asked) : json !== undefined ? filled(withPort(json, request.socket.localPort!)) : base64 === undefined ? filled(body) : Buffer.from(base64, "base64");
        const answer = () => response.writeHead(status, headers).end(content);
        if (delayMs === 0) answer();
        else setTimeout(answer, delayMs);
      });
    },
  };
}

export type HttpCase = { server?: Answer[]; http?: { timeoutMs?: number; maxResponseBytes?: number; trusted?: boolean } };

/** Runs a case with its server, if it has one. `http_case` in `tests/contract/scripted_http_server.py` explains the fields. */
export async function withServer<C extends HttpCase>(given: C, use: (own: C, http?: HttpPolicy, seen?: Seen[]) => Promise<void>): Promise<void> {
  if (given.server === undefined) return use(given);
  const { seen, listener } = scripted(given.server);
  const { trusted, ...limits } = given.http ?? {};
  const identity = trusted === undefined ? undefined : selfSigned("localhost");
  const policy = { allowedHosts: ["127.0.0.1", "localhost"], allowPrivateAddresses: true, ...limits, ...(trusted ? { ca: identity!.cert } : {}) };
  await serving(listener, (port) => use(JSON.parse(withPort(given, port)) as C, policy, seen), identity);
}
