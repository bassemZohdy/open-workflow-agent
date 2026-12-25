import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

export type Answer = { status?: number; headers?: Record<string, string>; body?: string; base64?: string; delayMs?: number };
export type Seen = { method: string; target: string; headers: Record<string, string>; operation: string; sameOperation: boolean; body: unknown };

const RECORDED = ["accept", "authorization", "content-type", "x-one", "x-sent"];

/** Runs `use` with the port of a local server. */
export async function serving<T>(listener: RequestListener, use: (port: number) => Promise<T>): Promise<T> {
  const server = createServer(listener);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    return await use((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
}

/** Gives the answers in order and records the requests, as `tests/contract/scripted_http_server.py` does. */
export function scripted(answers: readonly Answer[]): { seen: Seen[]; listener: RequestListener } {
  const seen: Seen[] = [];
  return {
    seen,
    listener(request, response) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => {
        const { status = 200, headers = {}, body = "", base64, delayMs = 0 } = answers[Math.min(seen.length, answers.length - 1)];
        const text = Buffer.concat(chunks).toString("utf8");
        const operation = String(request.headers["idempotency-key"]);
        seen.push({
          method: request.method!, target: request.url!, operation, sameOperation: request.headers["x-owa-operation-id"] === operation,
          headers: Object.fromEntries(RECORDED.filter((name) => name in request.headers).map((name) => [name, String(request.headers[name])])),
          body: text === "" ? null : JSON.parse(text),
        });
        const answer = () => response.writeHead(status, headers).end(base64 === undefined ? body : Buffer.from(base64, "base64"));
        if (delayMs === 0) answer();
        else setTimeout(answer, delayMs);
      });
    },
  };
}
