import { byCodePoint } from "./data-schema.js";
import type { Json } from "./expressions.js";

/** Core sorts the keys of what it stores, which expressions such as `to_entries` show. */
export function sortKeys(value: Json): Json {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort(byCodePoint).map((key) => [key, sortKeys(value[key])]));
}

/** Compact JSON with sorted keys. Equal values have the same text; objects alone cannot keep the order of keys such as "10". */
export function canonicalJson(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort(byCodePoint).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

/** A number as core writes it: a float always has a point or an exponent. */
function numberText(value: number | bigint): string {
  if (typeof value === "bigint") return String(value);
  if (value === 0) return Object.is(value, -0) ? "-0.0" : "0.0";
  const [digits, exponent] = value.toExponential().split("e");
  const power = Number(exponent);
  if (power < -4 || power >= 16) return `${digits}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  const text = String(value);
  return text.includes(".") ? text : `${text}.0`;
}

/**
 * The text that core keeps of a document and takes the fingerprint of. The document must have been read
 * with `bigint` for integers, because `1` and `1.0` are not the same text.
 */
export function sourceJson(value: unknown): string {
  if (typeof value === "number" || typeof value === "bigint") return numberText(value);
  if (Array.isArray(value)) return `[${value.map(sourceJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.entries(value).sort(([left], [right]) => byCodePoint(left, right)).map(([key, item]) => `${JSON.stringify(key)}:${sourceJson(item)}`).join(",")}}`;
}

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

const MAX_EVENTS = 64;
const MAX_EVENT_ID = 256;

/** The data of each event of a finite stream, read one by one. Only plain messages are accepted. */
export function* eventData(stream: string): Generator<string> {
  const frames = stream.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n\n");
  if (frames.length > MAX_EVENTS + 1 || frames.pop()!.trim() !== "") throw new SyntaxError("the event stream is too long or has no end");
  for (const frame of frames) {
    const data: string[] = [];
    let event = "message";
    for (const line of frame.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const [, field, value] = /^([^:]*): ?(.*)$/s.exec(line) ?? [];
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else if (field !== "id" || value.length > MAX_EVENT_ID) throw new SyntaxError("unknown field in an event");
    }
    if (data.length === 0) continue;
    if (event !== "message") throw new SyntaxError("unknown event");
    yield data.join("\n");
  }
}
