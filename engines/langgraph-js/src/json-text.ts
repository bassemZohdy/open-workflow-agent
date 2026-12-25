import type { Json } from "./expressions.js";

/** `JSON.parse` keeps the last of two equal keys without a word. Here they are an error. */
export function parseJson(text: string): Json {
  const value = JSON.parse(text) as Json;
  const open: (Set<string> | undefined)[] = [];
  for (const [token, content, colon] of text.matchAll(/("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?|[{}[\]]/g)) {
    if (token === "{") open.push(new Set());
    else if (token === "[") open.push(undefined);
    else if (token === "}" || token === "]") open.pop();
    else if (colon !== undefined) {
      const name = JSON.parse(content) as string;
      const names = open.at(-1)!;
      if (names.has(name)) throw new SyntaxError("duplicate key");
      names.add(name);
    }
  }
  return value;
}
