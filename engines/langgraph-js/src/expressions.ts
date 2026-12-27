import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { JqError, loadJq } from "jq-wasm";

/**
 * jq 1.8.2 evaluation of workflow-owned expressions, mirroring core's
 * `open_workflow_agent.expressions` for the literal-plus-expression profile.
 * The caller declares each slot's variables; other workflow-state variables are rejected up front.
 */

export class ExpressionFailure extends Error {
  constructor(message: string, readonly reason?: string) {
    super(message);
    this.name = "ExpressionFailure";
  }
}

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** jq with the evaluation mode of one workflow. `loose` takes any text in an expression slot as jq. */
export type Jq = Readonly<{ native: Awaited<ReturnType<typeof loadJq>>; loose: boolean }>;
export type Variables = Readonly<Record<string, Json>>;

/** jq itself stopped, usually because the expression used up its memory. That instance is unusable. */
export class ExpressionCrash extends Error {
  constructor() {
    super("jq ran out of resources while evaluating an expression");
    this.name = "ExpressionCrash";
  }
}

const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
/** jq keeps the program text on its 1 MiB stack, and a longer text can hang it instead of failing. */
const MAX_EXPRESSION_BYTES = 524_288;

// Identical text to core's _PRELUDE/_POSTLUDE: the line count is observable through $__loc__.
const PRELUDE = `
def env: error("environment access is disabled");
def input: error("external input is disabled");
def inputs: error("external input is disabled");
def debug: error("expression diagnostics are disabled");
def debug($messages): error("expression diagnostics are disabled");
def stderr: error("expression diagnostics are disabled");
def modulemeta: error("expression modules are disabled");
def halt: error("expression process control is disabled");
def halt_error: error("expression process control is disabled");
def halt_error($code): error("expression process control is disabled");
def now: error("ambient time access is disabled");
{} as $ENV | (
`;
// These tell core nothing, but here they would describe the jq command line that jq-wasm runs.
const COMMAND_LINE = 'def input_filename: null; def input_line_number: error("no input line"); def get_search_list: []; ';
const POSTLUDE = `
) | if any(..; type == "number" and (isnan or isinfinite))
    then error("non-finite expression output") else . end
`;

const DISABLED_FUNCTIONS = new Set(Array.from(PRELUDE.matchAll(/^def (\w+)/gm), ([, name]) => name));

// Core defines these for events that a task listens to and for input that ends a wait early, which this
// profile does not have. Every other variable
// is undefined outside the slots that declare it, exactly as in core.
const UNBOUND_AMBIENT = new Set(["$event", "$resume_input"]);

let compiled: Promise<WebAssembly.Module> | undefined;

/** A new jq instance. Every run has its own, so an expression that breaks jq cannot affect other runs. */
export async function loadExpressions(): Promise<Jq> {
  compiled ??= readFile(fileURLToPath(import.meta.resolve("jq-wasm/jq.wasm"))).then((bytes) => WebAssembly.compile(bytes));
  try {
    return { native: await loadJq({ wasmModule: await compiled }), loose: false };
  } catch (error) {
    compiled = undefined;
    throw error;
  }
}

export const INVALID_DATA = "expression data must be finite JSON with safe integers and bounded nesting";

export function validateExpressionData(value: unknown, depth = 0, maxDepth = 64): asserts value is Json {
  const invalid = () => new ExpressionFailure(INVALID_DATA, "invalid_json");
  if (depth > maxDepth) throw invalid();
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && Math.abs(value) > MAX_SAFE_INTEGER)) throw invalid();
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) validateExpressionData(item, depth + 1, maxDepth);
    return;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) validateExpressionData(item, depth + 1, maxDepth);
    return;
  }
  throw invalid();
}

function expressionString(value: Json): string {
  validateExpressionData(value);
  return typeof value === "string" ? value : JSON.stringify(value);
}

function stringEnd(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === "\\") {
      if (index + 1 < text.length && text[index + 1] === "(") index = groupEnd(text, index + 1, "(", ")") + 1;
      else index += 2;
    } else if (text[index] === '"') return index;
    else index += 1;
  }
  throw new ExpressionFailure("unterminated expression string");
}

function commentEnd(text: string, start: number): number {
  for (;;) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) return text.length;
    const line = text.slice(start, newline).replace(/\r+$/, "");
    const backslashes = line.length - line.replace(/\\+$/, "").length;
    start = newline + 1;
    if (backslashes % 2 === 0) return start;
  }
}

function groupEnd(text: string, start: number, opening: string, closing: string): number {
  let depth = 1;
  let index = start + 1;
  while (index < text.length) {
    const character = text[index];
    if (character === '"') {
      index = stringEnd(text, index) + 1;
      continue;
    }
    if (character === "#") {
      index = commentEnd(text, index);
      continue;
    }
    if (character === opening) depth += 1;
    else if (character === closing) {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  throw new ExpressionFailure("unterminated runtime expression");
}

function segments(text: string): [boolean, string][] {
  const result: [boolean, string][] = [];
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf("${", index);
    if (start < 0) {
      result.push([false, text.slice(index)]);
      break;
    }
    if (start > index) result.push([false, text.slice(index, start)]);
    const end = groupEnd(text, start + 1, "{", "}");
    result.push([true, text.slice(start + 2, end)]);
    index = end + 1;
  }
  return result;
}

/** The parts of a text that are outside its `${ }` expressions. */
export const literalSegments = (text: string): string[] => segments(text).filter(([executable]) => !executable).map(([, source]) => source);

function tokens(text: string): [string, number][] {
  const found: [string, number][] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] === '"') {
      const end = stringEnd(text, index);
      let current = index + 1;
      while (current < end) {
        if (text[current] === "\\") {
          if (current + 1 < end && text[current + 1] === "(") {
            const closing = groupEnd(text, current + 1, "(", ")");
            for (const [token, offset] of tokens(text.slice(current + 2, closing))) found.push([token, current + 2 + offset]);
            current = closing + 1;
          } else current += 2;
        } else current += 1;
      }
      index = end + 1;
    } else if (text[index] === "#") index = commentEnd(text, index);
    else {
      const match = /^\$?[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(index));
      if (match) {
        found.push([match[0], index]);
        index += match[0].length;
      } else index += 1;
    }
  }
  return found;
}

/** Words, fields with their dot and single marks; an interpolation reads as a group. */
function symbols(text: string): string[] {
  const found: string[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] === '"') {
      const end = stringEnd(text, index);
      index += 1;
      while (index < end) {
        if (text.startsWith("\\(", index)) {
          const closing = groupEnd(text, index + 1, "(", ")");
          found.push("(", ...symbols(text.slice(index + 2, closing)), ")");
          index = closing + 1;
        } else index += text[index] === "\\" ? 2 : 1;
      }
      index = end + 1;
    } else if (text[index] === "#") index = commentEnd(text, index);
    else {
      SYMBOL.lastIndex = index;
      const match = SYMBOL.exec(text);
      if (match) found.push(match[0]);
      index += match?.[0].length ?? 1;
    }
  }
  return found;
}

const SYMBOL = /[.$]?[A-Za-z_][A-Za-z0-9_]*|[^\s\w]/y;

/** Refuse a call of a disabled function in valid jq, but not a key, field or own definition. */
function refuseDisabledFunctions(source: string): void {
  const all = symbols(source);
  const own = new Set<string>();
  for (const [index, symbol] of all.entries()) {
    // As a key, `def` has a mark after it.
    if (symbol === "def" && /^\w/.test(all[index + 1])) {
      for (const name of all.slice(index + 1, all.indexOf(":", index))) own.add(name.replace("$", ""));
    }
  }
  const groups: string[] = [];
  for (const [index, symbol] of all.entries()) {
    if (["(", "[", "{"].includes(symbol)) groups.push(symbol);
    else if ([")", "]", "}"].includes(symbol)) groups.pop();
    else if (DISABLED_FUNCTIONS.has(symbol) && !own.has(symbol)) {
      const key = groups.at(-1) === "{" && ["{", ","].includes(all[index - 1]) && all[index + 1] !== "(";
      if (!key) throw new ExpressionFailure(`jq function is not enabled: ${symbol}`);
    }
  }
}

/** Everything before the prelude is on the first program line, so the prelude's line numbers are unchanged. */
function program(source: string, bindings: string): string {
  return bindings + COMMAND_LINE + PRELUDE + source + "\n" + POSTLUDE;
}

/** The variables a source uses. */
function usedVariables(source: string, variables: Variables): [string, Json][] {
  const names = new Set(tokens(source).map(([token]) => token));
  const used = Object.entries(variables).filter(([name]) => names.has(`$${name}`));
  // Core validates each binding with the same bounds; descriptor wrappers get a little extra depth.
  for (const [name, value] of used) validateExpressionData(value, 0, name === "workflow" || name === "task" ? 68 : 64);
  return used;
}

function admitLength(text: string): void {
  if (Buffer.byteLength(text, "utf8") > MAX_EXPRESSION_BYTES) throw new ExpressionFailure("expression is too long", "unsupported_profile");
}

function refuseDenied(source: string): void {
  for (const [token, position] of tokens(source)) {
    if (token === "$ENV") throw new ExpressionFailure("ambient environment access is not enabled");
    if (token === "include" || token === "import") {
      const before = source.slice(0, position).trimEnd();
      const after = source.slice(position + token.length).trimStart();
      if (!before.endsWith(".") && !after.startsWith(":")) throw new ExpressionFailure("expression modules are not enabled");
    }
  }
}

/** Admission: reject denied constructs, then compile (without running) via an uncalled definition. */
function admit(jq: Jq, source: string, scope: readonly string[]): void {
  admitLength(source);
  refuseDenied(source);
  if (tokens(source).some(([token]) => UNBOUND_AMBIENT.has(token))) {
    throw new ExpressionFailure("expression variables are not enabled in this profile", "unsupported_profile");
  }
  try {
    // jq drops uncalled definitions before resolving names; a branch that never runs forces
    // full compilation (undefined variables and functions) without executing the expression.
    const declared = scope.map((name) => `null as $${name} | `).join("");
    jq.native.json(null, `def __owa_admission: ${program(source, declared)};\nif false then __owa_admission else null end`);
  } catch {
    throw new ExpressionFailure("invalid jq expression");
  }
  refuseDisabledFunctions(source);
}

/** Admit every `${ }` segment in a value tree; keys are never evaluated. In loose mode, a bad one stays text. */
export function admitExpressions(jq: Jq, value: unknown, scope: readonly string[]): void {
  if (Array.isArray(value)) value.forEach((item) => admitExpressions(jq, item, scope));
  else if (value !== null && typeof value === "object") Object.values(value).forEach((item) => admitExpressions(jq, item, scope));
  else if (typeof value === "string" && jq.loose) admitLength(value);
  else if (typeof value === "string" && value.includes("${")) {
    for (const [executable, source] of segments(value)) if (executable) admit(jq, source, scope);
  }
}

export function hasExpression(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasExpression);
  if (value !== null && typeof value === "object") return Object.values(value).some(hasExpression);
  return typeof value === "string" && value.includes("${");
}

/** Whether evaluating this value can give another one. */
export function isDynamic(jq: Jq, value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => isDynamic(jq, item));
  if (value !== null && typeof value === "object") return Object.values(value).some((item) => isDynamic(jq, item));
  return typeof value === "string" && (jq.loose || value.includes("${"));
}

function evaluateAtom(jq: Jq, source: string, data: Json, variables: Variables): Json {
  validateExpressionData(data);
  // Strict mode has done this before the run.
  if (jq.loose) refuseDenied(source);
  const used = usedVariables(source, variables);
  // Variables are part of the input, not of the program text: only the text has to fit on jq's stack.
  const bindings = used.map(([name], index) => `.[${index + 1}] as $${name} | `).join("");
  let results: unknown[];
  try {
    results = jq.native.json([data, ...used.map(([, value]) => value)], program(source, `${bindings}.[0] | `));
  } catch (error) {
    throw error instanceof JqError ? new ExpressionFailure("jq expression evaluation failed") : new ExpressionCrash();
  }
  if (results.length !== 1) throw new ExpressionFailure("jq expression must produce exactly one JSON value");
  validateExpressionData(results[0]);
  return results[0] as Json;
}

export function evaluateExpression(jq: Jq, expression: Json, data: Json, variables: Variables): Json {
  validateExpressionData(data);
  if (Array.isArray(expression)) return expression.map((item) => evaluateExpression(jq, item, data, variables));
  if (expression !== null && typeof expression === "object") {
    return Object.fromEntries(Object.entries(expression).map(([key, item]) => [key, evaluateExpression(jq, item, data, variables)]));
  }
  if (typeof expression !== "string") {
    validateExpressionData(expression);
    return structuredClone(expression);
  }
  if (!isDynamic(jq, expression)) return expression;
  try {
    return evaluateText(jq, expression, data, variables);
  } catch (error) {
    if (jq.loose && error instanceof ExpressionFailure && error.reason === undefined) return expression;
    throw error;
  }
}

function evaluateText(jq: Jq, expression: string, data: Json, variables: Variables): Json {
  if (!expression.includes("${")) return evaluateAtom(jq, expression, data, variables);
  const parts = segments(expression);
  const expressions = parts.filter(([executable]) => executable).map(([, source]) => source);
  const literals = parts.filter(([executable]) => !executable).map(([, source]) => source);
  if (expressions.length === 1 && literals.join("").trim() === "") return evaluateAtom(jq, expressions[0], data, variables);
  return parts.map(([executable, source]) => (executable ? expressionString(evaluateAtom(jq, source, data, variables)) : source)).join("");
}
