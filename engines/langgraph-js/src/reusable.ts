import type { Json } from "./expressions.js";

type Mapping = { readonly [key: string]: Json };

/** The sections of `use` whose entries a workflow can name instead of repeating them. */
export const REUSABLE_SECTIONS = ["errors", "retries", "timeouts"] as const;
type Section = (typeof REUSABLE_SECTIONS)[number];

export class UnknownReusableError extends Error {
  constructor(section: Section, readonly reference: string) {
    super(`unknown reusable ${section} reference`);
  }
}

function mapping(value: unknown): value is Mapping {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pointer(name: string): string {
  return name.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** The timeouts, errors and retry policies that a workflow defines in `use`. */
export class Reusable {
  readonly #use: Mapping;

  constructor(use: Json | undefined) {
    this.#use = mapping(use) ? use : {};
  }

  /** `value` itself, or the definition it names. */
  resolve(value: unknown, section: Section, reference: string): unknown {
    if (typeof value !== "string") return value;
    const entries = this.#use[section];
    if (!mapping(entries) || !Object.hasOwn(entries, value)) throw new UnknownReusableError(section, reference);
    return entries[value];
  }

  /** Throws for the first unknown name in core's order. `definition` must match the official schema. */
  check(definition: Mapping): void {
    this.resolve(definition.timeout, "timeouts", "/timeout");
    this.#tasks(definition.do, "/do");
  }

  #tasks(items: Json, prefix: string): void {
    for (const [index, item] of (items as readonly Mapping[]).entries()) {
      for (const [name, body] of Object.entries(item)) this.#task(body as Mapping, `${prefix}/${index}/${pointer(name)}`);
    }
  }

  #task(body: Mapping, reference: string): void {
    this.resolve(body.timeout, "timeouts", `${reference}/timeout`);
    if (mapping(body.raise)) this.resolve(body.raise.error, "errors", `${reference}/raise/error`);
    if (mapping(body.catch)) {
      this.resolve(body.catch.retry, "retries", `${reference}/catch/retry`);
      if (body.catch.do !== undefined) this.#tasks(body.catch.do, `${reference}/catch/do`);
    }
    if (body.do !== undefined) this.#tasks(body.do, `${reference}/do`);
    if (body.try !== undefined) this.#tasks(body.try, `${reference}/try`);
    if (mapping(body.fork)) this.#tasks(body.fork.branches, `${reference}/fork/branches`);
  }
}
