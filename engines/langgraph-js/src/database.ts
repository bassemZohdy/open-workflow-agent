import { closeSync, openSync } from "node:fs";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementSync } from "node:sqlite";

import type { Json } from "./expressions.js";

export type Row = Record<string, SQLOutputValue>;

/** What a file holds. `application` and `version` are written in it, so that it is not opened as something else. */
export type Format = Readonly<{ name: string; application: number; version: number; schema: string }>;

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
export const encode = (value: unknown): string => JSON.stringify(value, (_, item: unknown) => (Object.is(item, -0) ? rawJSON("-0") : item)) ?? "null";
export const decode = (text: SQLOutputValue): Json => JSON.parse(text as string) as Json;

/** One SQLite file. After a failure nothing more is written, so nothing can go on without its records. */
export class Database {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private failure?: unknown;

  /** Without a path the data is lost when this is closed. */
  constructor(path: string | undefined, private readonly format: Format) {
    const { name, application, version, schema } = format;
    try {
      // The file holds private data, so only its owner may read it.
      if (path !== undefined) closeSync(openSync(path, "a", 0o600));
      this.db = new DatabaseSync(path ?? ":memory:", { timeout: 0 });
    } catch (cause) {
      throw new RunStoreError("failed", `${name} could not be opened`, { cause });
    }
    try {
      // First only read: a file of another program must stay as it is.
      this.isNew();
      // The lock is held until the file is closed or the process ends, however it ends.
      this.db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; BEGIN IMMEDIATE");
      if (this.isNew()) this.db.exec(`${schema}; PRAGMA application_id = ${application}; PRAGMA user_version = ${version}`);
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.close();
      // SQLITE_BUSY
      if ((cause as { errcode?: number }).errcode === 5) throw new RunStoreError("in_use", `${name} is in use`, { cause });
      throw new RunStoreError("failed", `${name} could not be opened`, { cause });
    }
  }

  /** Whether the file is still empty. It must not hold anything else than its format. */
  private isNew(): boolean {
    const pragma = (name: string) => Object.values(this.db.prepare(`PRAGMA ${name}`).get()!)[0];
    const [application, version] = [pragma("application_id"), pragma("user_version")];
    if (application === this.format.application && version === this.format.version) return false;
    if (application !== 0 || version !== 0 || this.db.prepare("SELECT 1 FROM sqlite_schema").get() !== undefined) throw new Error("unknown storage format");
    return true;
  }

  use<T>(work: () => T): T {
    if (this.failure !== undefined) throw new RunStoreError("failed", `${this.format.name} failed`, { cause: this.failure });
    try {
      return work();
    } catch (cause) {
      this.failure = cause;
      throw new RunStoreError("failed", `${this.format.name} failed`, { cause });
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
