import { closeSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementSync } from "node:sqlite";

import { BaseCheckpointSaver, copyCheckpoint } from "@langchain/langgraph";

import { type Found, type ListenerProgress, NOTHING_FOUND } from "./event-listener.js";
import { EventRejectedError, eventOf, type WorkflowEvent } from "./event-publication.js";
import { ExpressionFailure, type Json, validateExpressionData } from "./expressions.js";
import { canonicalJson, sortKeys } from "./json-text.js";

type Tuple = NonNullable<Awaited<ReturnType<BaseCheckpointSaver["getTuple"]>>>;
type Config = Tuple["config"];
type Row = Record<string, SQLOutputValue>;

/** `PRAGMA application_id` of these files ("OWAJ"), and the version of what is in them. */
const APPLICATION = 0x4f57414a;
const VERSION = 4;
const MAX_RUN_NAME_BYTES = 256;
/** The runs of a schedule have its name and a number. */
const MAX_SCHEDULE_NAME_BYTES = 239;
/** Core's default limits for the events it keeps, and how many a listener reads at once. */
const MAX_EVENTS = 10_000;
const MAX_EVENTS_BYTES = 67_108_864;
const EVENT_BATCH = 128;
/** How many runs that nothing waits for go on at the same time. As in core. */
const MAX_DETACHED = 16;
const DEFAULT_EVENT_SOURCE = "urn:open-workflow-agent:api";
/** Core accepts this event only from its approval service, which this package does not have. */
const APPROVAL_DECISION = "io.openworkflow.agent.approval.decided";

/**
 * Why a stored run did not start or did not end. `in_use`: another process has the file, or the run is
 * already active. `conflict`: the run was started with another workflow or input. `stopped`: the store
 * was closed or the caller gave up. `failed`: the file cannot be used. No reason ends a run: the same
 * call continues one that was `stopped`, or that `failed` once the file can be used again.
 */
export class RunStoreError extends Error {
  constructor(readonly reason: "in_use" | "conflict" | "stopped" | "failed", message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RunStoreError";
  }
}

const { rawJSON } = JSON as unknown as { rawJSON: (text: string) => unknown };
/** JSON, except that a negative zero keeps its sign. */
const encode = (value: unknown): string => JSON.stringify(value, (_, item: unknown) => (Object.is(item, -0) ? rawJSON("-0") : item)) ?? "null";
const decode = (text: SQLOutputValue): Json => JSON.parse(text as string) as Json;

/** LangGraph's places for writes that replace earlier ones instead of being kept. */
const SPECIAL_WRITES: Readonly<Record<string, number>> = { __error__: -1, __scheduled__: -2, __interrupt__: -3, __resume__: -4 };

/** Everything below `place`. No place has another control character than the line break that divides its parts. */
const BELOW = "place > ? || char(10) AND place < ? || char(11)";

const SCHEMA = `
  CREATE TABLE runs (run TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, workflow TEXT NOT NULL, input TEXT NOT NULL, identity TEXT NOT NULL, outcome TEXT, schedule TEXT, parent TEXT, root TEXT NOT NULL, depth INTEGER NOT NULL) STRICT;
  CREATE TABLE children (root TEXT PRIMARY KEY, started INTEGER NOT NULL) STRICT, WITHOUT ROWID;
  CREATE TABLE schedules (name TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, workflow TEXT NOT NULL, input TEXT NOT NULL, timezone TEXT NOT NULL, status TEXT NOT NULL, due REAL, pause REAL, sequence INTEGER NOT NULL, found TEXT) STRICT;
  CREATE TABLE records (run TEXT, place TEXT, kind TEXT, workflow TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (run, place, kind)) STRICT, WITHOUT ROWID;
  CREATE TABLE checkpoints (thread TEXT, ns TEXT, id TEXT NOT NULL, parent TEXT, checkpoint TEXT NOT NULL, metadata TEXT NOT NULL, PRIMARY KEY (thread, ns)) STRICT;
  CREATE TABLE writes (thread TEXT, ns TEXT, checkpoint TEXT, task TEXT, idx INTEGER, path TEXT NOT NULL, channel TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (thread, ns, checkpoint, task, idx)) STRICT;
  CREATE TABLE events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, id TEXT NOT NULL, event TEXT NOT NULL, bytes INTEGER NOT NULL, received INTEGER NOT NULL, UNIQUE (source, id)) STRICT;
  CREATE TABLE listeners (run TEXT, place TEXT, cursor INTEGER NOT NULL, PRIMARY KEY (run, place)) STRICT, WITHOUT ROWID;
  PRAGMA application_id = ${APPLICATION};
  PRAGMA user_version = ${VERSION};
`;

/** One SQLite file. After a failure nothing more is written, so no run can go on without its records. */
class Database {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private failure?: unknown;

  constructor(path: string) {
    try {
      // The file holds inputs and results, so only its owner may read it.
      closeSync(openSync(path, "a", 0o600));
      this.db = new DatabaseSync(path, { timeout: 0 });
    } catch (cause) {
      throw new RunStoreError("failed", "workflow storage could not be opened", { cause });
    }
    try {
      // The lock is held until the file is closed or the process ends, however it ends.
      this.db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; BEGIN IMMEDIATE");
      const pragma = (name: string) => Object.values(this.db.prepare(`PRAGMA ${name}`).get()!)[0];
      if (pragma("application_id") === 0 && pragma("user_version") === 0 && this.db.prepare("SELECT 1 FROM sqlite_schema").get() === undefined) this.db.exec(SCHEMA);
      else if (pragma("application_id") !== APPLICATION || pragma("user_version") !== VERSION) throw new Error("unknown storage format");
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.close();
      // SQLITE_BUSY
      if ((cause as { errcode?: number }).errcode === 5) throw new RunStoreError("in_use", "workflow storage is in use", { cause });
      throw new RunStoreError("failed", "workflow storage could not be opened", { cause });
    }
  }

  use<T>(work: () => T): T {
    if (this.failure !== undefined) throw new RunStoreError("failed", "workflow storage failed", { cause: this.failure });
    try {
      return work();
    } catch (cause) {
      this.failure = cause;
      throw new RunStoreError("failed", "workflow storage failed", { cause });
    }
  }

  private prepared(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (statement === undefined) this.statements.set(sql, statement = this.db.prepare(sql));
    return statement;
  }

  all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.use(() => this.prepared(sql).all(...values));
  }

  run(sql: string, ...values: SQLInputValue[]): void {
    this.use(() => this.prepared(sql).run(...values));
  }

  /** All of `work` is stored, or nothing. */
  together(work: () => void): void {
    this.use(() => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        work();
        this.db.exec("COMMIT");
      } catch (error) {
        if (this.db.isTransaction) this.db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  close(): void {
    this.failure ??= new Error("closed");
    this.db.close();
  }
}

/**
 * LangGraph's checkpoints. A thread keeps only its newest one, which is all that continuing needs.
 * Values are plain JSON: LangGraph's own format creates objects from data that looks like them, and
 * this data comes from users.
 */
export class Checkpoints extends BaseCheckpointSaver {
  constructor(private readonly db: Database) {
    super({
      dumpsTyped: async (value) => ["json", Buffer.from(encode(value), "utf8")],
      loadsTyped: async (_, data) => decode(typeof data === "string" ? data : Buffer.from(data).toString("utf8")),
    });
  }

  private tuple({ thread, ns, id, parent, checkpoint, metadata }: Row): Tuple {
    const at = (checkpoint_id: SQLOutputValue): Config => ({ configurable: { thread_id: thread, checkpoint_ns: ns, checkpoint_id } });
    // LangGraph applies the writes of a step in this order. SQLite compares text by code point, as it does.
    const writes = this.db.all("SELECT task, channel, value FROM writes WHERE thread = ? AND ns = ? AND checkpoint = ? ORDER BY path, task, idx", thread, ns, id);
    return this.db.use(() => ({
      config: at(id), checkpoint: decode(checkpoint) as unknown as Tuple["checkpoint"], metadata: decode(metadata) as unknown as Tuple["metadata"],
      ...(parent === null ? {} : { parentConfig: at(parent) }),
      pendingWrites: writes.map(({ task, channel, value }) => [task as string, channel as string, decode(value)]),
    }));
  }

  async getTuple({ configurable }: Config): Promise<Tuple | undefined> {
    const [row] = this.db.all("SELECT * FROM checkpoints WHERE thread = ? AND ns = ?", configurable?.thread_id, configurable?.checkpoint_ns ?? "");
    const id = configurable?.checkpoint_id;
    return row === undefined || (id !== undefined && id !== "" && row.id !== id) ? undefined : this.tuple(row);
  }

  async* list(config: Config, { limit = Infinity, before, filter = {} }: Parameters<BaseCheckpointSaver["list"]>[1] = {}): AsyncGenerator<Tuple> {
    const { thread_id: thread, checkpoint_ns: ns, checkpoint_id: id } = config.configurable ?? {};
    const earlier = before?.configurable?.checkpoint_id;
    let left = limit;
    for (const row of this.db.all("SELECT * FROM checkpoints WHERE ? IS NULL OR thread = ? ORDER BY thread, ns", thread ?? null, thread ?? null)) {
      if ((ns !== undefined && row.ns !== ns) || (id && row.id !== id) || (earlier && (row.id as string) >= earlier)) continue;
      const tuple = this.tuple(row);
      if (Object.entries(filter).some(([key, value]) => (tuple.metadata as Record<string, unknown>)[key] !== value)) continue;
      if (left-- <= 0) return;
      yield tuple;
    }
  }

  async put({ configurable }: Config, checkpoint: Tuple["checkpoint"], metadata: NonNullable<Tuple["metadata"]>): Promise<Config> {
    const { thread_id: thread, checkpoint_ns: ns = "", checkpoint_id: parent = null } = configurable ?? {};
    this.db.together(() => {
      this.db.run("INSERT OR REPLACE INTO checkpoints VALUES (?, ?, ?, ?, ?, ?)", thread, ns, checkpoint.id, parent, encode(copyCheckpoint(checkpoint)), encode(metadata));
      this.db.run("DELETE FROM writes WHERE thread = ? AND ns = ? AND checkpoint <> ?", thread, ns, checkpoint.id);
    });
    return { configurable: { thread_id: thread, checkpoint_ns: ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites({ configurable }: Config, writes: [string, unknown][], task: string, path = ""): Promise<void> {
    const { thread_id: thread, checkpoint_ns: ns = "", checkpoint_id: id } = configurable ?? {};
    this.db.together(() => {
      for (const [index, [channel, value]] of writes.entries()) {
        const special = SPECIAL_WRITES[channel];
        this.db.run(`INSERT OR ${special === undefined ? "IGNORE" : "REPLACE"} INTO writes VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, thread, ns, id, task, special ?? index, path, channel, encode(value));
      }
    });
  }

  async deleteThread(thread: string): Promise<void> {
    this.db.together(() => {
      for (const table of ["checkpoints", "writes"]) this.db.run(`DELETE FROM ${table} WHERE thread = ?`, thread);
    });
  }
}

/** The events that were received, in the order of their arrival, for all runs of the file. */
class Inbox {
  private readonly waiting = new Set<() => void>();
  private newest: number;

  constructor(private readonly db: Database) {
    this.newest = (db.all("SELECT max(sequence) AS newest FROM events")[0].newest ?? 0) as number;
  }

  receive(properties: Json): WorkflowEvent {
    if (typeof properties !== "object" || properties === null || Array.isArray(properties)) throw new EventRejectedError("event envelope is invalid or exceeds configured bounds");
    try {
      // A record adds one level to the event.
      validateExpressionData(properties, 1);
    } catch (error) {
      if (!(error instanceof ExpressionFailure)) throw error;
      throw new EventRejectedError("event envelope is invalid or exceeds configured bounds");
    }
    const event = sortKeys(eventOf(properties, DEFAULT_EVENT_SOURCE) as Json) as WorkflowEvent;
    if (event.type === APPROVAL_DECISION) throw new EventRejectedError("approval decisions must be submitted through the approval API");
    const [known] = this.db.all("SELECT event FROM events WHERE source = ? AND id = ?", event.source, event.id);
    if (known !== undefined) {
      const saved = this.db.use(() => decode(known.event)) as WorkflowEvent;
      // A generated time does not make it another event.
      const same = (properties as Record<string, Json>).time === undefined ? { ...event, time: saved.time } : event;
      if (canonicalJson(same as Json) !== canonicalJson(saved as Json)) throw new EventRejectedError("event identity is already bound to different content");
      return saved;
    }
    const text = encode(event);
    const bytes = Buffer.byteLength(text, "utf8");
    const [kept] = this.db.all("SELECT count(*) AS events, coalesce(sum(bytes), 0) AS bytes FROM events");
    if (kept.events as number >= MAX_EVENTS || kept.bytes as number + bytes > MAX_EVENTS_BYTES) throw new EventRejectedError("durable event storage capacity is exhausted");
    this.newest = this.db.all("INSERT INTO events (source, id, event, bytes, received) VALUES (?, ?, ?, ?, ?) RETURNING sequence", event.source, event.id, text, bytes, Date.now())[0].sequence as number;
    for (const wake of this.waiting) wake();
    return event;
  }

  after(cursor: number): { sequence: number; event: WorkflowEvent }[] {
    return this.db.all("SELECT sequence, event FROM events WHERE sequence > ? ORDER BY sequence LIMIT ?", cursor, EVENT_BATCH)
      .map(({ sequence, event }) => ({ sequence: sequence as number, event: this.db.use(() => decode(event)) as WorkflowEvent }));
  }

  /** Waits for an event after `cursor`, or until one of the signals stops this. */
  async arrival(cursor: number, signals: readonly AbortSignal[]): Promise<void> {
    const stop = AbortSignal.any([...signals]);
    if (stop.aborted || this.newest > cursor) return;
    await new Promise<void>((wake) => {
      const done = () => {
        this.waiting.delete(done);
        stop.removeEventListener("abort", done);
        wake();
      };
      this.waiting.add(done);
      stop.addEventListener("abort", done);
    });
  }

  /** An event that a listener has not looked at yet stays. */
  forget(before: number): void {
    this.db.run("DELETE FROM events WHERE received < ? AND NOT EXISTS (SELECT 1 FROM listeners WHERE cursor < events.sequence)", before);
  }
}

/** Whether two places are in different branches of the same fork. */
function apart(left: string, right: string): boolean {
  const other = right.split("\n");
  const parts = left.split("\n");
  const index = parts.findIndex((part, index) => part !== other[index]);
  return index >= 0 && parts[index].startsWith("branch ") && (other[index] ?? "").startsWith("branch ");
}

/**
 * What one run has to remember besides LangGraph's checkpoints. Every record belongs to a place, such
 * as the second visit of a task in the third item of a loop, and is never changed.
 */
export class Journal {
  constructor(
    private readonly db: Database, readonly checkpoints: Checkpoints, private readonly inbox: Inbox, private readonly run: string, private readonly workflow: string,
    /** The first run of all that led to this one. */
    private readonly root: string,
    /** Aborts when the store closes: running calls end normally, but nothing new starts. */
    readonly closing: AbortSignal,
  ) {}

  /** The records of a workflow that this run started. */
  of(workflow: string): Journal {
    return new Journal(this.db, this.checkpoints, this.inbox, this.run, workflow, this.root, this.closing);
  }

  thread(place: string): string {
    return `${this.run}\n${place}`;
  }

  find<T extends Json>(place: string, kind: string): T | undefined {
    const [row] = this.db.all("SELECT value FROM records WHERE run = ? AND place = ? AND kind = ?", this.run, place, kind);
    return row && this.db.use(() => decode(row.value) as T);
  }

  /** Keeps the first value for each place and kind. */
  add(place: string, kind: string, value: Json): void {
    this.db.run("INSERT OR IGNORE INTO records VALUES (?, ?, ?, ?, ?)", this.run, place, kind, this.workflow, encode(value));
  }

  once<T extends Json>(place: string, kind: string, create: () => T): T {
    const known = this.find<T>(place, kind);
    if (known !== undefined) return known;
    const value = create();
    this.add(place, kind, value);
    return value;
  }

  /** How many tasks this workflow has started. */
  started(): number {
    return this.db.all("SELECT count(*) AS n FROM records WHERE run = ? AND kind = 'start' AND workflow = ?", this.run, this.workflow)[0].n as number;
  }

  /** How many workflows the first run and all that it led to have started. */
  children(): number {
    return (this.db.all("SELECT started FROM children WHERE root = ?", this.root)[0]?.started ?? 0) as number;
  }

  /** The task at `place` starts a workflow and waits for it. */
  startChild(place: string, identity: Json, reference: string): void {
    this.db.together(() => {
      this.addChild(place, identity);
      this.add(place, "sent", reference);
    });
  }

  /** The task at `place` starts a workflow as a run of its own, named by its ID, and has the output `output`. */
  detachChild(place: string, identity: Json & { id: string }, child: Readonly<{ workflow: string; fingerprint: string; input: Json; depth: number }>, output: Json): void {
    this.db.together(() => {
      this.addChild(place, identity);
      this.db.run("INSERT INTO runs VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)", identity.id, child.fingerprint, child.workflow, encode(child.input), encode(identity), this.run, this.root, child.depth);
      this.add(place, "answer", { value: output });
    });
  }

  private addChild(place: string, identity: Json): void {
    this.add(place, "child", identity);
    this.db.run("INSERT INTO children VALUES (?, 1) ON CONFLICT (root) DO UPDATE SET started = started + 1", this.root);
  }

  /** The task of a call at or below `place` that was sent and has no known outcome. */
  unresolved(place: string): string | undefined {
    const [row] = this.db.all(
      `SELECT value FROM records AS sent WHERE run = ? AND kind = 'sent' AND (place = ? OR ${BELOW})
        AND NOT EXISTS (SELECT 1 FROM records WHERE run = sent.run AND place = sent.place AND kind = 'answer') ORDER BY place`,
      this.run, place, place, place);
    return row && this.db.use(() => decode(row.value) as string);
  }

  /** How a fork ends. The run no longer needs what the branches in `dropped` do, so nothing asks for their calls. */
  decide(place: string, decision: Json, dropped: readonly string[]): void {
    this.db.together(() => {
      this.add(place, "fork", decision);
      for (const branch of dropped) {
        this.db.run(`INSERT OR IGNORE INTO records SELECT run, place, 'answer', workflow, '{"dropped":true}' FROM records WHERE run = ? AND kind = 'sent' AND ${BELOW}`, this.run, branch, branch);
        this.stopListening(branch);
      }
    });
  }

  /** How an attempt failed. Nothing goes on listening in it. */
  fail(place: string, failure: Json): void {
    this.db.together(() => {
      this.add(place, "failure", failure);
      this.stopListening(place);
    });
  }

  private stopListening(place: string): void {
    this.db.run(`DELETE FROM listeners WHERE run = ? AND ${BELOW}`, this.run, place, place);
  }

  /**
   * How far the listener at `place` has read. A new one begins after the last event that this workflow has
   * taken, so no event is taken twice in a row. The branches of a fork do not take events from each other.
   */
  listen(place: string): number {
    const [known] = this.db.all("SELECT cursor FROM listeners WHERE run = ? AND place = ?", this.run, place);
    if (known !== undefined) return known.cursor as number;
    const taken = this.db.all("SELECT place, value ->> 'sequence' AS sequence FROM records WHERE run = ? AND kind = 'event' AND workflow = ?", this.run, this.workflow);
    const cursor = Math.max(0, ...taken.filter((event) => !apart(place, event.place as string)).map(({ sequence }) => sequence as number));
    this.db.run("INSERT INTO listeners VALUES (?, ?, ?)", this.run, place, cursor);
    return cursor;
  }

  events(cursor: number): { sequence: number; event: WorkflowEvent }[] {
    return this.inbox.after(cursor);
  }

  /** The listener at `place` needs none of the events up to `cursor`. */
  skip(place: string, cursor: number): void {
    this.db.run("UPDATE listeners SET cursor = ? WHERE run = ? AND place = ?", cursor, this.run, place);
  }

  /** What the listener at `place` made of the event `progress.sequence`, as its record number `ordinal`. */
  take(place: string, ordinal: number, progress: ListenerProgress): void {
    this.db.together(() => {
      this.add(`${place}\nevent ${ordinal}`, "event", progress as Json);
      if (progress.done) this.db.run("DELETE FROM listeners WHERE run = ? AND place = ?", this.run, place);
      else this.skip(place, progress.sequence);
    });
  }

  arrival(cursor: number, signal: AbortSignal | undefined): Promise<void> {
    return this.inbox.arrival(cursor, signal === undefined ? [this.closing] : [signal, this.closing]);
  }

  /** Whether the scope at `place` has a checkpoint. Its tasks cannot have records without one. */
  async begun(place: string): Promise<boolean> {
    if (await this.checkpoints.getTuple({ configurable: { thread_id: this.thread(place) } }) !== undefined) return true;
    const [record] = this.db.all(`SELECT 1 FROM records WHERE run = ? AND ${BELOW} LIMIT 1`, this.run, place, place);
    this.db.use(() => { if (record !== undefined) throw new Error("a checkpoint is missing"); });
    return false;
  }
}

export type StoredRun = Readonly<{ journal: Journal; identity: Json; depth: number; cancelled: AbortSignal; end: (outcome: Json) => void; release: () => void }>;

/** What the events of a schedule have led to since its last run. */
export type TriggerProgress = Readonly<{ found: Found; events: readonly WorkflowEvent[] }>;

/** @internal A schedule that this process has. Each change is stored when its method returns. */
export type StoredSchedule = Readonly<{
  /** Aborts when the schedule is cancelled. */
  cancelled: AbortSignal;
  /** Aborts when the store closes. */
  closing: AbortSignal;
  /** `due` is null while the schedule waits for the end of a run, or for events. */
  state: () => { status: "active" | "faulted" | "cancelled"; due: number | null };
  /** Its runs that have not ended, the oldest first. */
  unfinished: (limit: number) => { run: string; input: Json }[];
  /** Creates the next run and sets when the one after it is due. With `cursor` it is the run for the events up to there. */
  begin: (input: Json, next: number | null, cursor?: number) => void;
  /** The events that the schedule has not looked at, and what the ones before them led to. */
  trigger: () => TriggerProgress & { cursor: number; next: { sequence: number; event: WorkflowEvent }[] };
  /** The schedule has looked at the events up to `cursor`. */
  advance: (cursor: number, progress?: TriggerProgress) => void;
  arrival: (cursor: number, stop: AbortSignal) => Promise<void>;
  release: () => void;
}>;

function assertName(name: unknown, limit: number, what: string): asserts name is string {
  if (typeof name !== "string" || name === "" || Buffer.byteLength(name, "utf8") > limit || /[\p{Cc}\p{Cs}]/u.test(name)) {
    throw new TypeError(`the name of a ${what} needs 1 to ${limit} bytes and no control characters`);
  }
}

/** @internal How a cancelled run ends, with the error that core gives. */
export const CANCELLED = {
  error: { code: "invocation_cancelled", message: "invocation cancellation requested", reference: "", problem: null, catchView: null, uncatchable: true },
} as const;

/**
 * A file on a local disk that keeps runs, so that another process can continue them. Only one store at a
 * time can have the file open. It holds workflows, inputs, results and errors as readable text.
 */
export class WorkflowStore {
  private readonly db: Database;
  /** @internal */
  readonly checkpoints: Checkpoints;
  private readonly inbox: Inbox;
  private readonly active = new Map<string, AbortController>();
  private readonly queue: (() => Promise<unknown>)[] = [];
  private detached = 0;
  private readonly closing = new AbortController();
  private idle?: () => void;

  constructor(path: string) {
    if (typeof path !== "string" || path === "" || path.includes("\0")) throw new TypeError("a workflow store needs the path of a file");
    this.db = new Database(resolve(path));
    this.checkpoints = new Checkpoints(this.db);
    try {
      this.inbox = new Inbox(this.db);
      // What a cancelled run left behind if its process ended before the run had stopped.
      const ended = "(SELECT run FROM runs WHERE outcome IS NOT NULL)";
      for (const table of ["records", "listeners"]) this.db.run(`DELETE FROM ${table} WHERE run IN ${ended}`);
      for (const table of ["checkpoints", "writes"]) this.db.run(`DELETE FROM ${table} WHERE substr(thread, 1, instr(thread, char(10)) - 1) IN ${ended}`);
    } catch (error) {
      // Nobody else could open the file again.
      this.db.close();
      throw error;
    }
  }

  /**
   * Keeps an event for the `listen` tasks of all runs in this file, also those that start later. It is stored
   * when this returns. An event with a known `source` and `id` is the same one: it is not kept again, and
   * refused with an `EventRejectedError` if its content differs. A missing `id`, `source` or `time` is filled in.
   */
  receive(event: Readonly<Partial<WorkflowEvent> & { type: string }>): WorkflowEvent {
    this.assertOpen();
    return this.inbox.receive(event as Json);
  }

  /** Removes the events that were received before a time, except those that a listener still has to read. */
  forgetEvents(before: Date): void {
    this.assertOpen();
    this.inbox.forget(before.getTime());
  }

  private assertOpen(): void {
    if (this.closing.signal.aborted) throw new RunStoreError("stopped", "workflow storage is closed");
  }

  /**
   * The runs that have not ended, in the order of their names, with what a call needs to continue them. Those of
   * schedules are not here. `parent` is the run that started this one with `await: false`.
   */
  unfinished(): { run: string; workflow: string; input: Json; parent?: string }[] {
    return this.db.all("SELECT run, workflow, input, parent FROM runs WHERE outcome IS NULL AND schedule IS NULL ORDER BY run")
      .map(({ run, workflow, input, parent }) => ({
        run: run as string, workflow: workflow as string, input: this.db.use(() => decode(input)), ...(parent === null ? {} : { parent: parent as string }),
      }));
  }

  /** @internal Starts a run that nothing waits for, or later if too many of them go on. What does not start stays unfinished. */
  detach(start: () => Promise<unknown>): void {
    this.queue.push(start);
    this.startDetached();
  }

  private startDetached(): void {
    while (this.detached < MAX_DETACHED && this.queue.length > 0 && !this.closing.signal.aborted) {
      this.detached++;
      void this.queue.shift()!().finally(() => {
        this.detached--;
        this.startDetached();
      });
    }
  }

  /**
   * Ends a run for good, also one that no process has at the moment: nothing continues it, and the same call
   * gives an `invocation_cancelled` error. It is stored when this returns. An active run then stops its calls
   * and ends. False if there is no such run or it had already ended, with an outcome that stays.
   */
  cancel(run: string): boolean {
    this.assertOpen();
    if (this.db.all("SELECT 1 FROM runs WHERE run = ? AND outcome IS NULL", run).length === 0) return false;
    this.end(run, CANCELLED);
    this.active.get(run)?.abort();
    return true;
  }

  /** The schedules that have not ended, in the order of their names, with what a call needs to continue them. */
  schedules(): { schedule: string; workflow: string; input: Json; timezone: string }[] {
    return this.db.all("SELECT name, workflow, input, timezone FROM schedules WHERE status = 'active' ORDER BY name")
      .map(({ name, workflow, input, timezone }) => ({ schedule: name as string, workflow: workflow as string, input: this.db.use(() => decode(input)), timezone: timezone as string }));
  }

  /** Ends a schedule and all its runs for good, as `cancel` ends one. False if there is no such schedule or it had already ended. */
  cancelSchedule(name: string): boolean {
    this.assertOpen();
    if (this.db.all("SELECT 1 FROM schedules WHERE name = ? AND status = 'active'", name).length === 0) return false;
    const runs = this.db.all("SELECT run FROM runs WHERE schedule = ? AND outcome IS NULL", name).map(({ run }) => run as string);
    this.db.together(() => {
      this.db.run("UPDATE schedules SET status = 'cancelled', due = NULL, found = NULL WHERE name = ?", name);
      this.db.run("DELETE FROM listeners WHERE run = ?", `\n${name}`);
      for (const run of runs) this.settle(run, CANCELLED);
    });
    for (const active of [`\n${name}`, ...runs]) this.active.get(active)?.abort();
    return true;
  }

  /** Removes a schedule that has ended, but not the results of its runs. Its name can then be used for a new one. */
  forgetSchedule(name: string): void {
    if (this.active.has(`\n${name}`)) throw new RunStoreError("in_use", "the schedule is active");
    this.db.run("DELETE FROM schedules WHERE name = ? AND status <> 'active'", name);
  }

  /** The outcome replaces everything that only continuing needed. The first one counts. */
  private end(run: string, outcome: Json): void {
    this.db.together(() => this.settle(run, outcome));
  }

  private settle(run: string, outcome: Json): void {
    const [ending] = this.db.all("SELECT schedule FROM runs WHERE run = ? AND outcome IS NULL", run);
    this.db.run("UPDATE runs SET outcome = ? WHERE run = ? AND outcome IS NULL", encode(outcome), run);
    for (const table of ["records", "listeners"]) this.db.run(`DELETE FROM ${table} WHERE run = ?`, run);
    for (const table of ["checkpoints", "writes"]) this.db.run(`DELETE FROM ${table} WHERE thread > ? || char(10) AND thread < ? || char(11)`, run, run);
    if (ending === undefined || ending.schedule === null) return;
    // With `after` the next run waits for this one, and there is none if this one failed.
    const { error } = outcome as { error?: { code: string } };
    if (error === undefined) this.db.run("UPDATE schedules SET due = ? + pause WHERE name = ? AND pause IS NOT NULL AND status = 'active'", Date.now(), ending.schedule);
    else this.db.run("UPDATE schedules SET status = ? WHERE name = ? AND pause IS NOT NULL AND status = 'active'", error.code === CANCELLED.error.code ? "cancelled" : "faulted", ending.schedule);
  }

  /** Removes the result of a run that has ended. Its name can then be used for a new run. */
  forget(run: string): void {
    if (this.active.has(run)) throw new RunStoreError("in_use", "the run is active");
    this.db.together(() => {
      this.db.run("DELETE FROM runs WHERE run = ? AND outcome IS NOT NULL", run);
      this.db.run("DELETE FROM children WHERE root NOT IN (SELECT root FROM runs)");
    });
  }

  /** Starts nothing new, waits for the calls that are running, and closes the file. Unfinished runs can be continued. */
  async close(): Promise<void> {
    if (this.closing.signal.aborted) return;
    this.closing.abort();
    if (this.active.size > 0) await new Promise<void>((done) => { this.idle = done; });
    this.db.close();
  }

  /** @internal Begins or continues a run, or returns the outcome of one that has ended. */
  open(run: string, workflow: string, fingerprint: string, input: Json, create: () => { id: string } & Record<string, Json>): StoredRun | { outcome: Json } {
    assertName(run, MAX_RUN_NAME_BYTES, "run");
    this.assertOpen();
    if (this.active.has(run)) throw new RunStoreError("in_use", "the run is already active");
    const text = encode(input);
    let [row] = this.db.all("SELECT * FROM runs WHERE run = ?", run);
    if (row === undefined) {
      const identity = create();
      row = { fingerprint, input: text, identity: encode(identity), outcome: null, root: identity.id, depth: 0 };
      this.db.run("INSERT INTO runs VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, 0)", run, fingerprint, workflow, text, row.identity, identity.id);
    } else if (row.fingerprint !== fingerprint || row.input !== text) {
      throw new RunStoreError("conflict", "the run was started with another workflow or input");
    }
    if (row.outcome !== null) return { outcome: this.db.use(() => decode(row.outcome)) };
    const identity = this.db.use(() => decode(row.identity)) as { id: string } & Record<string, Json>;
    return {
      identity, depth: row.depth as number, ...this.activate(run), end: (outcome) => this.end(run, outcome),
      journal: new Journal(this.db, this.checkpoints, this.inbox, run, identity.id, row.root as string, this.closing.signal),
    };
  }

  private activate(name: string): { cancelled: AbortSignal; release: () => void } {
    const active = new AbortController();
    this.active.set(name, active);
    return {
      cancelled: active.signal,
      release: () => {
        this.active.delete(name);
        if (this.active.size === 0) this.idle?.();
      },
    };
  }

  /** @internal Begins or continues a schedule. `pause` is for `after`, and `create` makes the identity of a run. */
  openSchedule(
    name: string, definition: Readonly<{ workflow: string; fingerprint: string; input: Json; timezone: string; due: number | null; pause: number | null }>,
    create: () => { id: string } & Record<string, Json>,
  ): StoredSchedule {
    assertName(name, MAX_SCHEDULE_NAME_BYTES, "schedule");
    this.assertOpen();
    // No run can have this name, so nothing mistakes one for the other.
    const key = `\n${name}`;
    if (this.active.has(key)) throw new RunStoreError("in_use", "the schedule is already active");
    const { workflow, fingerprint, timezone, due, pause } = definition;
    const input = encode(definition.input);
    const [row] = this.db.all("SELECT * FROM schedules WHERE name = ?", name);
    if (row === undefined) this.db.run("INSERT INTO schedules VALUES (?, ?, ?, ?, ?, 'active', ?, ?, 1, NULL)", name, fingerprint, workflow, input, timezone, due, pause);
    else if (row.fingerprint !== fingerprint || row.input !== input || row.timezone !== timezone) {
      throw new RunStoreError("conflict", "the schedule was started with another workflow, input or time zone");
    }
    const cursor = () => (this.db.all("SELECT cursor FROM listeners WHERE run = ? AND place = ''", key)[0]?.cursor ?? 0) as number;
    const advance = (to: number) => this.db.run("INSERT OR REPLACE INTO listeners VALUES (?, '', ?)", key, to);
    return {
      ...this.activate(key), closing: this.closing.signal,
      state: () => this.db.all("SELECT status, due FROM schedules WHERE name = ?", name)[0] as ReturnType<StoredSchedule["state"]>,
      unfinished: (limit) => this.db.all("SELECT run, input FROM runs WHERE schedule = ? AND outcome IS NULL ORDER BY rowid LIMIT ?", name, limit)
        .map(({ run, input }) => ({ run: run as string, input: this.db.use(() => decode(input)) })),
      begin: (input, next, to) => this.db.together(() => {
        let { sequence } = this.db.all("SELECT sequence FROM schedules WHERE name = ?", name)[0] as { sequence: number };
        while (this.db.all("SELECT 1 FROM runs WHERE run = ?", `${name}/${sequence}`).length > 0) sequence++;
        const identity = create();
        this.db.run("INSERT INTO runs VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, 0)", `${name}/${sequence}`, fingerprint, workflow, encode(input), encode(identity), name, identity.id);
        this.db.run("UPDATE schedules SET due = ?, sequence = ?, found = NULL WHERE name = ?", next, sequence + 1, name);
        if (to !== undefined) advance(to);
      }),
      trigger: () => {
        const [{ found }] = this.db.all("SELECT found FROM schedules WHERE name = ?", name);
        const at = cursor();
        const progress = found === null ? { found: NOTHING_FOUND, events: [] } : this.db.use(() => decode(found)) as unknown as TriggerProgress;
        return { ...progress, cursor: at, next: this.inbox.after(at) };
      },
      advance: (to, progress) => this.db.together(() => {
        if (progress !== undefined) this.db.run("UPDATE schedules SET found = ? WHERE name = ?", encode(progress), name);
        advance(to);
      }),
      arrival: (at, stop) => this.inbox.arrival(at, [stop]),
    };
  }
}
