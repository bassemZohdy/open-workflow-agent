import timers from "node:timers/promises";

import type { Json } from "./expressions.js";
import { isSpace } from "./pattern.js";

/** Core's retry policy. Times are in seconds. */
export type RetryPolicy = Readonly<{
  /** Retries after the first attempt; without it there is no limit. */
  count?: number;
  /** For all retries together, from the first failure. */
  duration?: number;
  /** For each retry. The first attempt has no limit. */
  attemptDuration?: number;
  delay: number;
  backoff: "constant" | "linear" | "exponential";
  jitter: Readonly<{ from: number; to: number }>;
}>;

/** The policy is schema-valid but core does not accept its values. */
export class RetryPolicyError extends Error {}
/** The duration is schema-valid but is not one that core accepts. */
export class DurationError extends RetryPolicyError {}

type Declaration = { readonly [key: string]: Json | undefined };

const UNITS = { days: 86_400, hours: 3_600, minutes: 60, seconds: 1, milliseconds: 0.001 } as const;
const ISO_DURATION = /^P(?:([0-9]+(?:\.[0-9]+)?)D)?(?:T(?:([0-9]+(?:\.[0-9]+)?)H)?(?:([0-9]+(?:\.[0-9]+)?)M)?(?:([0-9]+(?:\.[0-9]+)?)S)?)?$/i;

function isoSeconds(text: string): number | undefined {
  const parts = ISO_DURATION.exec(text)?.slice(1);
  if (parts === undefined || parts.every((part) => part === undefined)) return undefined;
  return [UNITS.days, UNITS.hours, UNITS.minutes, UNITS.seconds].reduce((sum, unit, index) => sum + Number(parts[index] ?? 0) * unit, 0);
}

/** Core has no years, months or weeks, and evaluates no expression here. */
export function seconds(value: Json | undefined): number | undefined {
  if (value === undefined) return undefined;
  let total = 0;
  if (typeof value === "string") {
    const read = isoSeconds(value);
    if (read === undefined) throw new DurationError(`invalid duration: ${value}`);
    total = read;
  } else {
    for (const [unit, size] of Object.entries(UNITS)) total += Number((value as Declaration)[unit] ?? 0) * size;
  }
  if (!Number.isFinite(total) || total < 0) throw new RetryPolicyError("retry durations must be finite and nonnegative");
  return total;
}

const SUFFIXES: Readonly<Record<string, number>> = { ms: UNITS.milliseconds, s: UNITS.seconds, m: UNITS.minutes, h: UNITS.hours };
/** Python's `float` allows the same space around a number, but not the control characters that `strip` removes. */
const AMOUNT = /^(?:[^\S\ufeff]|\x85)*([+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?)(?:[^\S\ufeff]|\x85)*$/i;

/** `text` without the space around it that Python's `strip` removes. */
function stripped(text: string): string {
  const characters = Array.from(text);
  const kept = (character: string) => !isSpace(character.codePointAt(0)!);
  return characters.slice(Math.max(characters.findIndex(kept), 0), characters.findLastIndex(kept) + 1).join("");
}

/** What a unit of a duration counts, or nothing if it is no number. */
function amount(value: Json | undefined): number | undefined {
  const read = typeof value === "string" ? AMOUNT.exec(value)?.[1] : value;
  return ["string", "number", "boolean"].includes(typeof read) ? Number(read) : undefined;
}

/**
 * How long a `wait` lasts, in seconds, or nothing if a unit has no number. An expression can give more
 * than the language allows: core also takes a number of seconds, `5 ms`, null and lowercase text.
 */
export function waitSeconds(value: Json): number | undefined {
  if (value === null) return 0;
  if (typeof value === "number" || typeof value === "boolean") return Number(value);
  if (typeof value === "string") {
    const text = stripped(value).toLowerCase();
    const [, count, space = "", unit = "s"] = /^([0-9]+(?:\.[0-9]+)?)([^a-z0-9]*)(ms|s|m|h)?$/.exec(text) ?? [];
    if (count !== undefined && stripped(space) === "") return Number(count) * SUFFIXES[unit];
    const read = isoSeconds(text);
    if (read !== undefined) return read;
  } else if (!Array.isArray(value)) {
    const declared = value as Declaration;
    if (declared.after !== undefined) return waitSeconds(declared.after);
    const units = Object.entries(UNITS).filter(([unit]) => declared[unit] !== undefined);
    const counts = units.map(([unit]) => amount(declared[unit]));
    if (counts.includes(undefined)) return undefined;
    if (units.length > 0) return units.reduce((sum, [, size], index) => sum + counts[index]! * size, 0);
  }
  throw new DurationError(`invalid duration: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

/** `value` has passed the official schema. */
export function compileRetry(value: Declaration): RetryPolicy {
  const part = (parent: Declaration, key: string) => (parent[key] ?? {}) as Declaration;
  const limit = part(value, "limit");
  const attempt = part(limit, "attempt");
  const count = attempt.count as number | undefined;
  if (count !== undefined && count < 0) throw new RetryPolicyError("retry count must be a nonnegative integer");
  const from = seconds(part(value, "jitter").from) ?? 0;
  const to = seconds(part(value, "jitter").to) ?? 0;
  if (from > to) throw new RetryPolicyError("retry jitter lower bound must not exceed its upper bound");
  const duration = seconds(limit.duration);
  const attemptDuration = seconds(attempt.duration);
  const backoff = part(value, "backoff");
  return {
    ...(count === undefined ? {} : { count }), ...(duration === undefined ? {} : { duration }),
    ...(attemptDuration === undefined ? {} : { attemptDuration }), delay: seconds(value.delay) ?? 0,
    backoff: "exponential" in backoff ? "exponential" : "linear" in backoff ? "linear" : "constant", jitter: { from, to },
  };
}

/** `retries` counts those already made. */
export function retryDelay(policy: RetryPolicy, retries: number): number {
  const factor = policy.backoff === "exponential" ? 2 ** retries : policy.backoff === "linear" ? retries + 1 : 1;
  const { from, to } = policy.jitter;
  return policy.delay * factor + from + Math.random() * (to - from);
}

/** A longer Node timer would fire at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** Waits, or rejects when `signal` aborts. */
export async function sleep(delay: number, signal?: AbortSignal): Promise<void> {
  const end = performance.now() + delay * 1000;
  for (let left = delay * 1000; left > 0; left = end - performance.now()) {
    await timers.setTimeout(Math.min(Math.ceil(left), MAX_TIMER_MS), undefined, { signal });
  }
}
