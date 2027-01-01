import type { Json } from "./expressions.js";

type Mapping = { readonly [key: string]: Json };

/** The sections of `use` whose entries a workflow can name instead of repeating them. */
export const REUSABLE_SECTIONS = ["errors", "retries", "timeouts"] as const;
type Section = (typeof REUSABLE_SECTIONS)[number];

/** Core's limit on functions that call functions. */
const MAX_FUNCTION_DEPTH = 32;
/** Calls that a workflow function cannot replace: protocols, and `name:version@catalog`. */
const PROTOCOLS = new Set(["http", "mcp", "a2a", "openapi", "grpc", "asyncapi"]);
export const CATALOG_CALL = /^([a-z0-9][a-z0-9-]*):([A-Za-z0-9.+-]+)@([A-Za-z][A-Za-z0-9_-]*)$/;
const NUMBER = "(?:0|[1-9][0-9]*)";
const PRERELEASE = `(?:${NUMBER}|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)`;
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PRERELEASE}(?:\\.${PRERELEASE})*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$`);

export const isVersion = (text: string): boolean => VERSION.test(text);

export class ReusableError extends Error {
  constructor(message: string, readonly reference: string, readonly code: "workflow_semantic_error" | "unsupported_workflow_feature" = "workflow_semantic_error") {
    super(message);
  }
}

function mapping(value: unknown): value is Mapping {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function pointer(name: string): string {
  return name.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** Tasks that run before and after every task of a type. */
export type Extension = Readonly<{ reference: string; extend: string; when?: string; before?: Json; after?: Json }>;
/** `composite` was the one task of earlier versions that had sub-tasks, in sequence or parallel. */
const EXTENSION_TARGETS = { for: "for", do: "composite", fork: "composite", call: "call", emit: "emit", listen: "listen", raise: "raise", run: "run", set: "set", switch: "switch", try: "try", wait: "wait" };

/** What a workflow defines in `use`. */
export class Reusable {
  readonly #use: Mapping;
  /** Functions by name, in the order of the source; each is one task. */
  readonly functions: ReadonlyMap<string, Mapping>;
  readonly extensions: readonly Extension[];

  /** `names` are the function names in the order of the source, which decides what is reported first. */
  constructor(use: Json | undefined, names: readonly string[]) {
    this.#use = mapping(use) ? use : {};
    const { functions, extensions = [] } = this.#use;
    this.extensions = (extensions as readonly Mapping[]).flatMap((item, index) => Object.entries(item).map(([name, value]) => {
      const { when, ...others } = value as Omit<Extension, "reference">;
      // As in the examples of the DSL, `when` needs no `${ }`.
      const condition = when === undefined ? {} : { when: when.includes("${") ? when : `\${ ${when} }` };
      return { ...others, ...condition, reference: `/use/extensions/${index}/${pointer(name)}` };
    }));
    this.functions = new Map(mapping(functions) ? names.map((name) => [name, functions[name] as Mapping]) : []);
  }

  /** The extension of a task. No task has more than one. */
  extensionOf(body: Record<string, unknown>): Extension | undefined {
    const target = Object.entries(EXTENSION_TARGETS).find(([kind]) => Object.hasOwn(body, kind))?.[1];
    return this.extensions.find(({ extend }) => extend === "all" || extend === target);
  }

  /** `value` itself, or the definition it names. */
  resolve(value: unknown, section: Section, reference: string): unknown {
    if (typeof value !== "string") return value;
    const entries = this.#use[section];
    if (!mapping(entries) || !Object.hasOwn(entries, value)) throw new ReusableError(`unknown reusable ${section} reference`, reference);
    return entries[value];
  }

  /** Throws for the first bad name or recursive function in core's order. `definition` must match the official schema. */
  check(definition: Mapping): void {
    this.resolve(definition.timeout, "timeouts", "/timeout");
    this.#tasks(definition.do, "/do", new Set());
    const calls = new Map<string, ReadonlySet<string>>();
    for (const [name, body] of this.functions) {
      const called = new Set<string>();
      this.#task(body, `/use/functions/${pointer(name)}`, called);
      calls.set(name, called);
    }
    for (const { reference, before, after } of this.extensions) {
      for (const [phase, tasks] of Object.entries({ before, after })) if (tasks !== undefined) this.#tasks(tasks, `${reference}/${phase}`, new Set());
    }
    const heights = new Map<string, number>();
    for (const name of calls.keys()) height(name, calls, heights, []);
    for (const name of calls.keys()) {
      if (PROTOCOLS.has(name) || isVersion(CATALOG_CALL.exec(name)?.[2] ?? "")) {
        throw new ReusableError("reusable functions cannot shadow protocol or catalog calls", `/use/functions/${pointer(name)}`);
      }
    }
    for (const [index, { extend, reference }] of this.extensions.entries()) {
      if (this.extensions.slice(0, index).some((other) => other.extend === extend || other.extend === "all" || extend === "all")) {
        throw new ReusableError("extensions of the same task are not supported: their order is not specified", reference, "unsupported_workflow_feature");
      }
    }
  }

  #tasks(items: Json, prefix: string, calls: Set<string>): void {
    for (const [index, item] of (items as readonly Mapping[]).entries()) {
      for (const [name, body] of Object.entries(item)) this.#task(body as Mapping, `${prefix}/${index}/${pointer(name)}`, calls);
    }
  }

  #task(body: Mapping, reference: string, calls: Set<string>): void {
    if (typeof body.call === "string" && this.functions.has(body.call)) calls.add(body.call);
    this.resolve(body.timeout, "timeouts", `${reference}/timeout`);
    if (mapping(body.raise)) this.resolve(body.raise.error, "errors", `${reference}/raise/error`);
    if (mapping(body.catch)) {
      this.resolve(body.catch.retry, "retries", `${reference}/catch/retry`);
      if (body.catch.do !== undefined) this.#tasks(body.catch.do, `${reference}/catch/do`, calls);
    }
    if (body.do !== undefined) this.#tasks(body.do, `${reference}/do`, calls);
    if (body.try !== undefined) this.#tasks(body.try, `${reference}/try`, calls);
    if (mapping(body.fork)) this.#tasks(body.fork.branches, `${reference}/fork/branches`, calls);
  }
}

/** How many functions deep a call of `name` goes. `path` holds the functions that lead to it. */
function height(name: string, calls: ReadonlyMap<string, ReadonlySet<string>>, known: Map<string, number>, path: readonly string[]): number {
  const reference = `/use/functions/${pointer(name)}`;
  if (path.includes(name)) throw new ReusableError("recursive reusable function references are not enabled", `${reference}/call`);
  const tooDeep = () => new ReusableError(`reusable function depth exceeds ${MAX_FUNCTION_DEPTH}`, reference);
  if (path.length >= MAX_FUNCTION_DEPTH) throw tooDeep();
  let result = known.get(name);
  if (result === undefined) {
    result = 1 + Math.max(0, ...[...calls.get(name)!].map((called) => height(called, calls, known, [...path, name])));
    if (result > MAX_FUNCTION_DEPTH) throw tooDeep();
    known.set(name, result);
  }
  return result;
}
