import type { WorkflowEvent } from "./event-publication.js";
import type { Json } from "./expressions.js";
import { canonicalJson } from "./json-text.js";

type Correlation = Readonly<{ from: string; expect?: Json }>;
type EventFilter = Readonly<{ with: Readonly<Record<string, Json>>; correlate: Readonly<Record<string, Correlation>> }>;

/** `listen.to`: which events a listener takes, and when it has enough. */
export type EventStrategy = Readonly<{
  mode: "one" | "all" | "any";
  filters: readonly EventFilter[];
  /** For `any`: a condition for the event that ends it, or the events that do. */
  until?: string | EventStrategy;
}>;

/** What a listener has found so far: the values that events must share, and the filters of `all` that have an event. */
export type Found = Readonly<{ correlations: Readonly<Record<string, Json>>; matched: number[]; until?: Found }>;

/** The state of a listener after the event `sequence`. `event` is set if the event belongs to its output. */
export type ListenerProgress = Found & Readonly<{ sequence: number; event?: WorkflowEvent; done: boolean }>;

/** How the expressions of a listener are evaluated. */
export type EventExpressions = Readonly<{
  matches: (text: string, pattern: string) => boolean;
  holds: (condition: string, value: Json) => boolean;
  evaluate: (expression: string, event: Json) => Json;
}>;

export type ReadMode = "data" | "envelope" | "raw";

export const NOTHING_FOUND: Found = { correlations: {}, matched: [] };

/** The strategy that the language schema has accepted. `expect` gives the value of each expectation. */
export function eventStrategy(to: Json, expect: (value: Json) => Json = (value) => value): EventStrategy {
  const { until, ...rest } = to as Record<string, Json>;
  const [mode, selected] = Object.entries(rest)[0] as [EventStrategy["mode"], Json];
  return {
    mode,
    filters: ((mode === "one" ? [selected] : selected) as { with: Record<string, Json>; correlate?: Record<string, Correlation> }[]).map((filter) => ({
      with: filter.with,
      correlate: Object.fromEntries(Object.entries(filter.correlate ?? {}).map(([name, rule]) =>
        [name, { from: rule.from, ...(rule.expect === undefined ? {} : { expect: expect(rule.expect) }) }])),
    })),
    ...(until === undefined ? {} : { until: typeof until === "string" ? until : eventStrategy(until, expect) }),
  };
}

/** Whether a listener has enough before any event: `all` without filters, also as the end of an `any`. */
export function needsNoEvent({ mode, filters, until }: EventStrategy): boolean {
  return mode === "all" ? filters.length === 0 : typeof until === "object" && needsNoEvent(until);
}

export function readEvent(event: WorkflowEvent, read: ReadMode): Json {
  if (read === "raw") return canonicalJson(event as Json);
  return read === "envelope" ? event as Json : event.data ?? null;
}

const equal = (left: Json, right: Json) => canonicalJson(left) === canonicalJson(right);

/** The correlation values of an event that the filter accepts. */
function accept(filter: EventFilter, event: Readonly<Record<string, Json>>, known: Found["correlations"], { matches, holds, evaluate }: EventExpressions): Record<string, Json> | undefined {
  const conditions: [string, string][] = [];
  // As in core, conditions come last, so they see only events that fit otherwise.
  for (const [name, expected] of Object.entries(filter.with)) {
    if (!Object.hasOwn(event, name)) return undefined;
    const value = event[name];
    if (typeof expected !== "string") {
      if (!equal(value, expected)) return undefined;
    } else if (expected.includes("${")) conditions.push([name, expected]);
    else if (typeof value !== "string" || !matches(value, expected)) return undefined;
  }
  if (!conditions.every(([name, condition]) => holds(condition, event[name]))) return undefined;
  const values: [string, Json][] = [];
  for (const [name, { from, expect }] of Object.entries(filter.correlate)) {
    const value = evaluate(from, event);
    if ((Object.hasOwn(known, name) && !equal(value, known[name])) || (expect !== undefined && !equal(value, expect))) return undefined;
    values.push([name, value]);
  }
  return Object.fromEntries(values);
}

/** What a listener makes of an event, or nothing if it is not for this listener. The same rules as in core. */
export function considerEvent(
  { mode, filters, until }: EventStrategy, event: WorkflowEvent, found: Found, read: ReadMode, expressions: EventExpressions,
): Found & { taken: boolean; done: boolean } | undefined {
  let { correlations } = found;
  const matched = [...found.matched];
  const ending = found.until === undefined ? {} : { until: found.until };
  if (typeof until === "object") {
    const end = considerEvent(until, event, found.until ?? NOTHING_FOUND, read, expressions);
    if (end !== undefined) return { correlations, matched, until: { correlations: end.correlations, matched: end.matched }, taken: false, done: end.done };
  }
  let accepted = mode === "any" && filters.length === 0;
  for (const [index, filter] of filters.entries()) {
    if (mode === "all" && found.matched.includes(index)) continue;
    const values = accept(filter, event as Record<string, Json>, correlations, expressions);
    if (values === undefined) continue;
    accepted = true;
    matched.push(index);
    correlations = { ...correlations, ...values };
  }
  if (!accepted) return undefined;
  // The event that fulfils the condition is not part of the output.
  if (typeof until === "string" && expressions.holds(until, readEvent(event, read))) return { correlations, matched, taken: false, done: true };
  return { correlations, ...ending, matched: mode === "all" ? matched : [], taken: true, done: mode === "all" ? matched.length === filters.length : until === undefined };
}
