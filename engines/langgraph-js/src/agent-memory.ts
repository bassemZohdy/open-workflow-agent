import { resolve } from "node:path";

import { Database, decode, encode, type Format } from "./database.js";
import type { Json } from "./expressions.js";
import { type AgentTool, ToolRefusedError } from "./model-call.js";

// Core's default limits when a deployment enables `memory.bounds`.
const MAX_TEXT_BYTES = 65_536;
const MAX_METADATA_BYTES = 16_384;
const MAX_METADATA_NODES = 4096;
const MAX_METADATA_DEPTH = 16;
const MAX_QUERY_BYTES = 4096;
const MAX_QUERY_TERMS = 32;
const MAX_RESULTS = 100;
const MAX_ENTRIES = 1000;
const MAX_OWNER_BYTES = 16_777_216;
const MAX_OWNER_NAME_BYTES = 512;
/** Python's white space, at which core splits a query. */
const SPACE = /[\t-\r\x1c- \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;

const FORMAT: Format = { name: "agent memory", application: 0x4f57414d, version: 1, schema: `
  CREATE TABLE owners (owner TEXT PRIMARY KEY, next INTEGER NOT NULL) STRICT, WITHOUT ROWID;
  CREATE TABLE entries (owner TEXT, id INTEGER, text TEXT NOT NULL, metadata TEXT NOT NULL, bytes INTEGER NOT NULL, created REAL NOT NULL, PRIMARY KEY (owner, id)) STRICT;
` };

type Request = { [key: string]: Json };

const refused = (reason: string) => new ToolRefusedError("bounded memory admission failed", { stage: "memory", reason });
const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");
/** Text with half a character would change when it is stored. */
const isStorable = (value: unknown, limit: number): value is string => typeof value === "string" && bytesOf(value) <= limit && Buffer.from(value, "utf8").toString("utf8") === value;
const isObject = (value: Json | undefined): value is Request => typeof value === "object" && value !== null && !Array.isArray(value);

function textOf(value: Json | undefined, limit: number, reason: string): string {
  if (!isStorable(value, limit)) throw refused(reason);
  return value;
}

function metadataOf(value: Json): string {
  const invalid = () => refused("metadata_invalid");
  if (!isObject(value)) throw invalid();
  const pending: [item: Json, depth: number][] = [[value, 0]];
  for (let nodes = 1; pending.length > 0; nodes++) {
    const [item, depth] = pending.pop()!;
    if (nodes > MAX_METADATA_NODES || depth > MAX_METADATA_DEPTH) throw invalid();
    if (typeof item === "object" && item !== null) {
      const parts = Object.values(item);
      if (parts.length > MAX_METADATA_NODES) throw invalid();
      for (const part of parts) pending.push([part, depth + 1]);
    }
  }
  return textOf(encode(value), MAX_METADATA_BYTES, "metadata_invalid");
}

/** The model writes the request, so it may not have a field that means nothing here. */
function fieldsOf(request: Json, allowed: readonly string[]): Request {
  if (!isObject(request) || Object.keys(request).some((key) => !allowed.includes(key))) throw refused("payload_invalid");
  return request;
}

/**
 * What agents remember from one workflow to the next. It is not part of a run: nothing in it is undone
 * when a run fails, and no run needs it to continue. One process at a time can have the file open.
 */
export class AgentMemory {
  private readonly db: Database;

  /** Without the path of a file, everything is forgotten when this is closed. */
  constructor(path?: string) {
    if (path !== undefined && (typeof path !== "string" || path === "" || path.includes("\0"))) throw new TypeError("agent memory needs the path of a file");
    this.db = new Database(path === undefined ? undefined : resolve(path), FORMAT);
  }

  /**
   * `add_memory`, `search_memory` and `delete_memory` for the entries of one owner, to use in `agentTools`.
   * Neither a workflow nor a model can choose the owner, so give each user or tenant one of its own.
   */
  tools(owner: string): AgentTool[] {
    if (!isStorable(owner, MAX_OWNER_NAME_BYTES) || owner === "") throw new RangeError("the owner of a memory is outside its bound");
    return [
      { name: "add_memory", invoke: async (request) => ({ id: this.add(owner, fieldsOf(request, ["text", "metadata"])) }) },
      { name: "search_memory", invoke: async (request) => this.search(owner, fieldsOf(request, ["query", "limit"])) },
      { name: "delete_memory", invoke: async (request) => ({ deleted: this.delete(owner, request) }) },
    ];
  }

  /** Forgets everything of one owner. */
  forget(owner: string): void {
    // The next ID stays, so that an old one never means a new entry.
    this.db.run("DELETE FROM entries WHERE owner = ?", owner);
  }

  close(): void {
    this.db.close();
  }

  private add(owner: string, request: Request): number {
    const text = textOf(request.text, MAX_TEXT_BYTES, "text_invalid");
    const metadata = metadataOf(Object.hasOwn(request, "metadata") ? request.metadata : {});
    const bytes = bytesOf(text) + bytesOf(metadata);
    const used = this.db.all("SELECT count(*) AS entries, coalesce(sum(bytes), 0) AS bytes FROM entries WHERE owner = ?", owner)[0] as { entries: number; bytes: number };
    if (used.entries >= MAX_ENTRIES || used.bytes + bytes > MAX_OWNER_BYTES) throw refused("quota_exceeded");
    const id = (this.db.all("SELECT next FROM owners WHERE owner = ?", owner)[0]?.next ?? 1) as number;
    this.db.together(() => {
      this.db.run("INSERT INTO owners VALUES (?, ?) ON CONFLICT (owner) DO UPDATE SET next = excluded.next", owner, id + 1);
      this.db.run("INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?)", owner, id, text, metadata, bytes, Date.now() / 1000);
    });
    return id;
  }

  /** Entries that have at least one word of the query, or all if it has none: first those with the most words, then the oldest. */
  private search(owner: string, request: Request): Json {
    const query = textOf(Object.hasOwn(request, "query") ? request.query : "", MAX_QUERY_BYTES, "query_invalid");
    const limit = Object.hasOwn(request, "limit") ? request.limit : 10;
    const terms = new Set(query.toLowerCase().split(SPACE).filter((term) => term !== ""));
    if (terms.size > MAX_QUERY_TERMS || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) throw refused("query_invalid");
    return this.db.all("SELECT id, text, metadata, created FROM entries WHERE owner = ? ORDER BY created, id", owner)
      .map((row) => {
        const text = (row.text as string).toLowerCase();
        return { row, found: [...terms].filter((term) => text.includes(term)).length };
      })
      .filter(({ found }) => terms.size === 0 || found > 0)
      .sort((one, other) => other.found - one.found)
      .slice(0, limit)
      .map(({ row }) => ({ id: row.id as number, text: row.text as string, metadata: this.db.use(() => decode(row.metadata)), created: row.created as number }));
  }

  private delete(owner: string, request: Json): boolean {
    if (!isObject(request)) throw refused("payload_invalid");
    const { id, ...rest } = request;
    if (Object.keys(rest).length > 0 || typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw refused("identifier_invalid");
    return this.db.all("DELETE FROM entries WHERE owner = ? AND id = ? RETURNING id", owner, id).length > 0;
  }
}
