import timers from "node:timers/promises";

import type { Json } from "./expressions.js";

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
const ISO_DURATION = /^P(?:([0-9]+(?:\.[0-9]+)?)D)?(?:T(?:([0-9]+(?:\.[0-9]+)?)H)?(?:([0-9]+(?:\.[0-9]+)?)M)?(?:([0-9]+(?:\.[0-9]+)?)S)?)?$/;

/** Core has no years, months or weeks, and evaluates no expression here. */
export function seconds(value: Json | undefined): number | undefined {
  if (value === undefined) return undefined;
  let total = 0;
  if (typeof value === "string") {
    const parts = ISO_DURATION.exec(value)?.slice(1);
    if (parts === undefined || parts.every((part) => part === undefined)) throw new DurationError(`invalid duration: ${value}`);
    const units = [UNITS.days, UNITS.hours, UNITS.minutes, UNITS.seconds];
    for (const [index, unit] of units.entries()) total += Number(parts[index] ?? 0) * unit;
  } else {
    for (const [unit, size] of Object.entries(UNITS)) total += Number((value as Declaration)[unit] ?? 0) * size;
  }
  if (!Number.isFinite(total) || total < 0) throw new RetryPolicyError("retry durations must be finite and nonnegative");
  return total;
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
