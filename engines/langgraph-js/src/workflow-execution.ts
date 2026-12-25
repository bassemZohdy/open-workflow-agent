import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

import { admitDataSchema, DataSchemaError, firstViolation } from "./data-schema.js";
import { admitExpressions, evaluateExpression, ExpressionFailure, hasExpression, loadExpressions, type Json, type Variables } from "./expressions.js";
import {
  agentPrompt, completeModel, DEFAULT_AGENT_INSTRUCTION, DEFAULT_MODEL_TIMEOUT_MS, MAX_AGENT_INSTRUCTION_BYTES,
  MAX_MODEL_TIMEOUT_MS, ModelCallError, ModelOutcomeUnknown, requestedTool, type WorkflowModel,
} from "./model-call.js";
import { loadWorkflowDefinition } from "./workflow-definition.js";

type SwitchCase = Readonly<{ name: string; when?: Json; next: string; endsWorkflow: boolean }>;
/** Loop bindings visible to a scope, and whether it runs inside a concurrent branch. */
type Scope = Readonly<{ bindings: readonly string[]; branch: boolean }>;
/** Task-level data flow. `$context` changes only through `exported`. */
type DataFlow = Readonly<{
  condition?: Json; from?: Json; as?: Json; exported?: Json;
  inputSchema?: Json; outputSchema?: Json; exportSchema?: Json;
}>;
/** Data and context of the last task that completed directly in a scope. */
type Progress = { data: Json; context: Json };
type Task = Readonly<{
  reference: string;
  key: string;
  name: string;
  next: string;
  endsWorkflow: boolean;
  flow: DataFlow;
  value?: Json;
  dynamic?: boolean;
  cases?: readonly SwitchCase[];
  loop?: Readonly<{ each: string; at: string; source: Json; guard?: Json; children: readonly Task[] }>;
  fallback?: SwitchCase;
  problem?: Readonly<Record<string, Json>>;
  /** A direct model call or an agent call; without `payload` the task input is used. */
  completion?: Readonly<{ agent: boolean; payload?: Json }>;
  children?: readonly Task[];
  attempt?: readonly Task[];
  branches?: readonly (readonly Task[])[];
  handler?: Readonly<{
    filter: Readonly<Record<string, Json>>;
    children: readonly Task[];
    next?: string;
    endsWorkflow?: boolean;
  }>;
}>;

const MAX_TASKS = 256;
const MAX_STEPS = 512;
const MAX_SCOPE_DEPTH = 8;
const MAX_VALUE_BYTES = 1_048_576;
const State = Annotation.Root({
  data: Annotation<Json>,
  context: Annotation<Json>,
  next: Annotation<string>,
  ended: Annotation<boolean>,
});

export class WorkflowExecutionError extends Error {
  constructor(
    readonly code: "unsupported_workflow_feature" | "workflow_semantic_error" | "workflow_execution_error" | "expression_error" | "model_error" | "tool_error",
    message: string,
    readonly reference: string,
    readonly problem?: Readonly<Record<string, Json>>,
    /** Values a `catch` filter sees for errors that are catchable but not OWS `raise` problems. */
    readonly catchView?: Readonly<Record<string, Json>>,
    /** Extra projected details for admission errors that carry more than a reference. */
    private readonly admission?: Readonly<Record<string, Json>>,
  ) {
    super(message);
    this.name = "WorkflowExecutionError";
    if (Buffer.byteLength(reference, "utf8") > 8192) this.reference = "/";
  }

  asDict() {
    return {
      code: this.code, message: this.message,
      details: this.problem === undefined ? { reference: this.reference, ...structuredClone(this.admission ?? {}) }
        : { ...structuredClone(this.problem), ...(this.reference === "" ? {} : { instance: this.reference }) },
    };
  }
}

/** An action may have happened without a known result, so `catch` never handles this. */
class UnresolvedActionError extends WorkflowExecutionError {}

/** What one workflow run shares across its scopes. */
type Run = { steps: number; readonly model?: WorkflowModel; readonly modelTimeoutMs: number; readonly agentInstruction: string };

function reject(reference: string): never {
  throw new WorkflowExecutionError(
    "unsupported_workflow_feature", "feature is outside the JavaScript literal execution profile", reference,
  );
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonValue(value: unknown, reference: string, depth = 0, literal = false): asserts value is Json {
  if (depth > 64) reject(reference);
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") {
    if (literal && value.includes("${")) reject(reference);
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) reject(reference);
    return;
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) reject(reference);
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value") || !descriptor.enumerable) reject(reference);
      jsonValue(descriptor.value, reference, depth + 1, literal);
    }
    return;
  }
  if (!object(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) reject(reference);
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) reject(reference);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!Object.hasOwn(descriptor, "value") || !descriptor.enumerable) reject(reference);
    jsonValue(descriptor.value, reference, depth + 1, literal);
  }
}

function bounded(value: unknown, reference: string, literal = false): Json {
  jsonValue(value, reference, 0, literal);
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_VALUE_BYTES) reject(reference);
  return structuredClone(value);
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function pointer(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

const FILTER_KEYS = ["type", "status", "instance", "title", "detail"] as const;

function compileFilter(catchBody: Record<string, unknown>, reference: string): Readonly<Record<string, Json>> {
  if (catchBody.errors === undefined) return {};
  const errors = catchBody.errors;
  if (!object(errors) || Object.keys(errors).length !== 1 || !object(errors.with)) reject(`${reference}/errors`);
  const filter = errors.with;
  const keys = Object.keys(filter);
  if (keys.length === 0 || keys.some((key) => !(FILTER_KEYS as readonly string[]).includes(key))) reject(`${reference}/errors/with`);
  for (const key of keys) {
    const value = filter[key];
    const valid = key === "status" ? typeof value === "number" && Number.isSafeInteger(value) : typeof value === "string";
    if (!valid) reject(`${reference}/errors/with/${key}`);
  }
  return bounded(filter, `${reference}/errors/with`, true) as Record<string, Json>;
}

function catchMatches(filter: Readonly<Record<string, Json>>, error: WorkflowExecutionError): boolean {
  const problem = error.catchView ?? error.problem ?? {};
  const message = problem.detail || problem.title || problem.type;
  const values: Record<string, Json | undefined> = {
    type: problem.type, status: problem.status, instance: error.reference,
    title: problem.title ?? error.code, detail: problem.detail ?? String(message),
  };
  return Object.entries(filter).every(([key, expected]) => values[key] === expected);
}

function admitSlotExpressions(value: Json, reference: string, names: readonly string[]): void {
  try {
    admitExpressions(value, names);
  } catch (error) {
    if (!(error instanceof ExpressionFailure)) throw error;
    if (error.reason === "unsupported_profile") reject(reference);
    throw new WorkflowExecutionError("expression_error", error.message, reference);
  }
}

const COMMUNICATION_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/communication";
const VALIDATION_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/validation";
const EXPRESSION_ERROR_TYPE = "https://serverlessworkflow.io/spec/1.0.0/errors/expression";

function evaluateSlot(task: Pick<Task, "reference">, data: Json, value: Json, variables: Variables): Json {
  try {
    const result = evaluateExpression(value, data, variables);
    if (Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_VALUE_BYTES) {
      throw new WorkflowExecutionError("workflow_execution_error", "expression result exceeds the value limit", task.reference);
    }
    return result;
  } catch (error) {
    if (!(error instanceof ExpressionFailure)) throw error;
    throw new WorkflowExecutionError(
      "expression_error", error.message, task.reference,
      error.reason === undefined ? {} : { reason: error.reason },
      { type: EXPRESSION_ERROR_TYPE, status: 400, title: "expression_error", detail: error.message },
    );
  }
}

const MODEL_CALL = "llm:1.0.0@default";
const AGENT_CALL = "agent:1.0.0@default";

async function callModel(task: Task, data: Json, variables: Variables, run: Run): Promise<Json> {
  const { agent, payload } = task.completion!;
  const value = payload === undefined ? data : hasExpression(payload) ? evaluateSlot(task, data, payload, variables) : payload;
  let tool: string | undefined;
  try {
    const prompt = agent ? agentPrompt(value, run.agentInstruction) : value;
    const answer = await completeModel(run.model!, prompt, run.modelTimeoutMs, (response) => bounded(response, task.reference));
    // A direct model call returns a tool request as data; only an agent would act on it.
    tool = agent ? requestedTool(answer) : undefined;
    if (tool === undefined) return answer;
  } catch (error) {
    if (error instanceof ModelOutcomeUnknown) {
      throw new UnresolvedActionError("workflow_execution_error", error.message, task.reference, { reason: error.reason });
    }
    if (!(error instanceof ModelCallError)) throw error;
    throw new WorkflowExecutionError("model_error", error.message, task.reference, {}, {
      type: COMMUNICATION_ERROR_TYPE, status: 500, title: "model_error", detail: error.message,
    });
  }
  const message = `agent tool is not approved for managed function context: ${tool}`;
  throw new WorkflowExecutionError("tool_error", message, task.reference, {}, {
    type: COMMUNICATION_ERROR_TYPE, status: 500, title: "tool_error", detail: message,
  });
}

/** jq truthiness: only `null` and `false` are false, so a literal string is true. */
function holds(task: Task, data: Json, condition: Json, variables: Variables): boolean {
  const outcome = hasExpression(condition) ? evaluateSlot(task, data, condition, variables) : condition;
  return outcome !== null && outcome !== false;
}

/** First matching `when` wins; the default applies only when none matches; jq truthiness. */
function selectCase(task: Task, data: Json, variables: Variables): SwitchCase | undefined {
  for (const item of task.cases ?? []) {
    if (holds(task, data, item.when!, variables)) return item;
  }
  return task.fallback;
}

// Core's reserved names; a binding may not shadow workflow state.
const RESERVED_BINDINGS = new Set([
  "ENV", "owa_native_channels", "input", "output", "context", "task", "workflow", "runtime", "authorization",
  "secrets", "event", "resume_input", "_task_reference", "_task_name", "_execution_reference",
]);

function admitBinding(name: string, reference: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || RESERVED_BINDINGS.has(name)) {
    throw new WorkflowExecutionError("workflow_semantic_error", "invalid or reserved expression binding", reference);
  }
  return name;
}

function compileDataSlot(
  body: Record<string, unknown>, section: string, key: string, reference: string, names: readonly string[],
): Json | undefined {
  const declaration = body[section];
  if (declaration === undefined) return undefined;
  if (!object(declaration) || Object.keys(declaration).some((field) => field !== key && field !== "schema")) reject(`${reference}/${section}`);
  if (declaration[key] === undefined) return undefined;
  const at = `${reference}/${section}/${key}`;
  const value = bounded(declaration[key], at);
  if (hasExpression(value)) admitSlotExpressions(value, at, names);
  return value;
}

/** Only inline JSON Schema 2020-12 documents are admitted; external resources are never fetched. */
function compileDataSchema(body: Record<string, unknown>, section: string, reference: string): Json | undefined {
  const declaration = body[section];
  if (!object(declaration) || declaration.schema === undefined) return undefined;
  const at = `${reference}/${section}/schema`;
  const schema = declaration.schema;
  if (!object(schema)) reject(at);
  if (schema.format !== undefined && schema.format !== "json" && schema.format !== "json:2020-12") reject(`${at}/format`);
  if (schema.resource !== undefined) reject(`${at}/resource`);
  if (typeof schema.document !== "boolean" && !object(schema.document)) reject(`${at}/document`);
  const document = bounded(schema.document, `${at}/document`);
  try {
    admitDataSchema(document);
  } catch (error) {
    if (!(error instanceof DataSchemaError)) throw error;
    if (error.reason === "invalid") throw new WorkflowExecutionError("workflow_semantic_error", "invalid inline data schema", at);
    if (error.reason === "reference") {
      throw new WorkflowExecutionError("workflow_semantic_error", "unresolved or invalid inline schema reference", `${at}/document${error.path}`);
    }
    reject(`${at}/document${error.path}`);
  }
  return document;
}

/** A violation is catchable; without a task `reference` it belongs to the workflow and has no instance. */
function enforceSchema(schema: Json | undefined, value: Json, label: string, reference: string): void {
  if (schema === undefined) return;
  let violation;
  try {
    violation = firstViolation(schema, value);
  } catch (error) {
    if (!(error instanceof DataSchemaError)) throw error;
    throw new WorkflowExecutionError("workflow_execution_error", "data schema evaluation limit exceeded", reference);
  }
  if (violation === undefined) return;
  const message = `${label} schema validation failed at ${violation.path}`;
  throw new WorkflowExecutionError(
    "workflow_semantic_error", message, reference, { ...violation, type: VALIDATION_ERROR_TYPE, status: 400 },
    { type: VALIDATION_ERROR_TYPE, status: 400, title: "workflow_semantic_error", detail: message },
  );
}

/** `if` and `input.from` run before `$input` exists; only `export.as` also sees `$output`. */
function compileDataFlow(body: Record<string, unknown>, reference: string, outer: readonly string[]): DataFlow {
  const from = compileDataSlot(body, "input", "from", reference, outer);
  const as = compileDataSlot(body, "output", "as", reference, [...outer, "input"]);
  const exported = compileDataSlot(body, "export", "as", reference, [...outer, "input", "output"]);
  const inputSchema = compileDataSchema(body, "input", reference);
  const outputSchema = compileDataSchema(body, "output", reference);
  const exportSchema = compileDataSchema(body, "export", reference);
  let condition: Json | undefined;
  if (body.if !== undefined) {
    if (typeof body.if !== "string") reject(`${reference}/if`);
    condition = bounded(body.if, `${reference}/if`);
    if (hasExpression(condition)) admitSlotExpressions(condition, `${reference}/if`, outer);
  }
  return {
    ...(condition === undefined ? {} : { condition }), ...(from === undefined ? {} : { from }),
    ...(as === undefined ? {} : { as }), ...(exported === undefined ? {} : { exported }),
    ...(inputSchema === undefined ? {} : { inputSchema }), ...(outputSchema === undefined ? {} : { outputSchema }),
    ...(exportSchema === undefined ? {} : { exportSchema }),
  };
}

const ROOT_SCOPE: Scope = { bindings: [], branch: false };

function compileScope(
  value: unknown, reference: string, budget: { tasks: number; readonly modelCalls: boolean }, depth = 0, offset = 0, scope: Scope = ROOT_SCOPE,
): readonly Task[] {
  if (!Array.isArray(value) || value.length === 0 || depth > MAX_SCOPE_DEPTH) reject(reference);
  const entries: { name: string; body: Record<string, unknown>; reference: string; key: string }[] = [];
  const names = new Map<string, string>();
  for (const [index, entry] of value.entries()) {
    if (!object(entry) || Object.keys(entry).length !== 1) reject(reference);
    const [name, body] = Object.entries(entry)[0];
    if (name.length === 0 || Buffer.byteLength(name, "utf8") > 256) reject(`${reference}/${index + offset}`);
    const taskReference = `${reference}/${index + offset}/${pointer(name)}`;
    if (names.has(name)) {
      throw new WorkflowExecutionError("workflow_semantic_error", "duplicate task name in scope", taskReference);
    }
    if (!object(body) || ++budget.tasks > MAX_TASKS) reject(taskReference);
    const key = `task_${index}`;
    names.set(name, key);
    entries.push({ name, body, reference: taskReference, key });
  }
  return freeze(entries.map((entry, index): Task => {
    const { name, body, reference: taskReference, key } = entry;
    if (Object.keys(body).some((field) => !["set", "do", "raise", "try", "catch", "fork", "switch", "call", "with", "for", "while", "then", "metadata", "if", "input", "output", "export"].includes(field))) reject(taskReference);
    const isLoop = Object.hasOwn(body, "for");
    const kinds = ["set", "do", "raise", "try", "fork", "switch", "call"].filter((kind) => Object.hasOwn(body, kind));
    // A loop is `for` with its `do` body; `while` is only meaningful on a loop.
    if (isLoop ? kinds.length !== 1 || kinds[0] !== "do" : kinds.length !== 1) reject(taskReference);
    if (Object.hasOwn(body, "while") && !isLoop) reject(taskReference);
    if (Object.hasOwn(body, "with") && !Object.hasOwn(body, "call")) reject(taskReference);
    if (Object.hasOwn(body, "catch") !== Object.hasOwn(body, "try")) reject(taskReference);
    const resolve = (transition: unknown, at: string, withTarget = false): { next: string; ends: boolean } => {
      if (typeof transition !== "string") reject(at);
      // Which branch ends the workflow first is timing-dependent, like `compete`.
      if (transition === "end" && scope.branch) reject(at);
      if (transition === "exit" || transition === "end") return { next: END, ends: transition === "end" };
      if (transition === "continue") return { next: entries[index + 1]?.key ?? END, ends: false };
      const target = names.get(transition);
      if (target === undefined) {
        throw new WorkflowExecutionError(
          "workflow_semantic_error", "transition target must belong to the current scope", at,
          undefined, undefined, withTarget ? { target: transition } : undefined,
        );
      }
      return { next: target, ends: false };
    };
    const outer = [...scope.bindings, "context"];
    const visible = [...outer, "input"];
    const flow = compileDataFlow(body, taskReference, outer);
    const { next, ends } = resolve(body.then ?? "continue", `${taskReference}/then`);
    let operation: Pick<Task, "value" | "dynamic" | "children" | "problem" | "attempt" | "handler" | "branches" | "cases" | "fallback" | "loop" | "completion">;
    if (isLoop) {
      const spec = body.for;
      if (!object(spec) || typeof spec.in !== "string" || Object.keys(spec).some((field) => !["each", "in", "at"].includes(field))
        || (spec.each !== undefined && typeof spec.each !== "string") || (spec.at !== undefined && typeof spec.at !== "string")) reject(`${taskReference}/for`);
      if (body.while !== undefined && typeof body.while !== "string") reject(`${taskReference}/while`);
      const each = (spec.each ?? "item") as string;
      const position = (spec.at ?? "index") as string;
      admitBinding(each, `${taskReference}/for/each`);
      admitBinding(position, `${taskReference}/for/at`);
      if (each === position) throw new WorkflowExecutionError("workflow_semantic_error", "loop item and index bindings must differ", taskReference);
      // `in` sees the enclosing scope only; `while` and the body also see the loop variables.
      const source = bounded(spec.in, `${taskReference}/for/in`);
      if (hasExpression(source)) admitSlotExpressions(source, `${taskReference}/for/in`, visible);
      const inner = [each, position];
      const guard = body.while === undefined ? undefined : bounded(body.while, `${taskReference}/while`);
      if (guard !== undefined && hasExpression(guard)) admitSlotExpressions(guard, `${taskReference}/while`, [...visible, ...inner]);
      operation = {
        loop: {
          each, at: position, source, ...(guard === undefined ? {} : { guard }),
          children: compileScope(body.do, `${taskReference}/do`, budget, depth + 1, 0, { ...scope, bindings: [...scope.bindings, ...inner] }),
        },
      };
    } else if (Object.hasOwn(body, "set")) {
      const value = bounded(body.set, `${taskReference}/set`);
      const dynamic = hasExpression(value);
      if (dynamic) admitSlotExpressions(value, `${taskReference}/set`, visible);
      operation = { value, dynamic };
    }
    else if (Object.hasOwn(body, "do")) operation = { children: compileScope(body.do, `${taskReference}/do`, budget, depth + 1, 0, scope) };
    else if (Object.hasOwn(body, "call")) {
      // Only the two built-in model calls, and only when the host supplied a model to run them.
      if ((body.call !== MODEL_CALL && body.call !== AGENT_CALL) || !budget.modelCalls) reject(taskReference);
      const at = `${taskReference}/with`;
      const payload = body.with === undefined ? undefined : bounded(body.with, at);
      if (payload !== undefined && hasExpression(payload)) admitSlotExpressions(payload, at, visible);
      operation = { completion: { agent: body.call === AGENT_CALL, ...(payload === undefined ? {} : { payload }) } };
    }
    else if (Object.hasOwn(body, "switch")) {
      const at = `${taskReference}/switch`;
      if (!Array.isArray(body.switch) || body.switch.length === 0) reject(at);
      const seen = new Set<string>();
      const cases: SwitchCase[] = [];
      let fallback: SwitchCase | undefined;
      for (const [slot, entry] of body.switch.entries()) {
        if (!object(entry) || Object.keys(entry).length !== 1) reject(`${at}/${slot}`);
        const [caseName, caseBody] = Object.entries(entry)[0];
        const caseReference = `${at}/${slot}/${pointer(caseName)}`;
        if (caseName.length === 0 || Buffer.byteLength(caseName, "utf8") > 256 || !object(caseBody)) reject(caseReference);
        if (seen.has(caseName)) throw new WorkflowExecutionError("workflow_semantic_error", "duplicate switch case name", caseReference);
        seen.add(caseName);
        if (Object.keys(caseBody).some((field) => field !== "when" && field !== "then")
          || (caseBody.when !== undefined && typeof caseBody.when !== "string")) reject(caseReference);
        const when = caseBody.when === undefined ? undefined : bounded(caseBody.when, `${caseReference}/when`);
        if (when !== undefined && hasExpression(when)) admitSlotExpressions(when, `${caseReference}/when`, visible);
        const target = resolve(caseBody.then, `${caseReference}/then`, true);
        const item: SwitchCase = { name: caseName, ...(when === undefined ? {} : { when }), next: target.next, endsWorkflow: target.ends };
        if (when === undefined) {
          if (fallback !== undefined) throw new WorkflowExecutionError("workflow_semantic_error", "switch must have at most one default case", at);
          fallback = item;
        } else cases.push(item);
      }
      operation = { cases, ...(fallback === undefined ? {} : { fallback }) };
    } else if (Object.hasOwn(body, "fork")) {
      const at = `${taskReference}/fork`;
      const fork = body.fork;
      if (!object(fork) || !Array.isArray(fork.branches) || fork.branches.length === 0
        || Object.keys(fork).some((field) => field !== "branches" && field !== "compete")
        || (fork.compete !== undefined && fork.compete !== false)) reject(at);
      operation = {
        branches: fork.branches.map((branch: unknown, slot: number) => {
          // A branch is one named task; its transitions would be outside the proven profile.
          if (object(branch) && Object.values(branch).some((task) => object(task) && Object.hasOwn(task, "then"))) reject(`${at}/branches/${slot}`);
          return compileScope([branch], `${at}/branches`, budget, depth + 1, slot, { ...scope, branch: true });
        }),
      };
    } else if (Object.hasOwn(body, "try")) {
      const handlerBody = body.catch;
      const at = `${taskReference}/catch`;
      if (!object(handlerBody) || !Object.hasOwn(handlerBody, "do")
        || Object.keys(handlerBody).some((field) => !["errors", "as", "do", "then"].includes(field))
        || (handlerBody.as !== undefined && typeof handlerBody.as !== "string")
        || (handlerBody.then !== undefined && body.then !== undefined)) reject(at);
      if (handlerBody.as !== undefined) admitBinding(handlerBody.as as string, `${at}/as`);
      const after = handlerBody.then === undefined ? undefined : resolve(handlerBody.then, `${at}/then`);
      operation = {
        attempt: compileScope(body.try, `${taskReference}/try`, budget, depth + 1, 0, scope),
        handler: {
          filter: compileFilter(handlerBody, at),
          children: compileScope(handlerBody.do, `${at}/do`, budget, depth + 1, 0, scope),
          ...(after === undefined ? {} : { next: after.next, endsWorkflow: after.ends }),
        },
      };
    } else {
      if (!object(body.raise) || Object.keys(body.raise).length !== 1 || !object(body.raise.error)) reject(`${taskReference}/raise`);
      operation = { problem: bounded(body.raise.error, `${taskReference}/raise/error`, true) as Record<string, Json> };
    }
    return {
      name, key, reference: taskReference, next, endsWorkflow: ends, flow,
      ...operation,
    };
  }));
}

type Outcome = { data: Json; context: Json; ended: boolean };

/**
 * Run one scope as a native graph. `bindings` holds loop variables only: every task derives its
 * own `$input` and `$output`, so neither is visible to nested tasks.
 */
async function runScope(
  tasks: readonly Task[], input: Json, inherited: Json, budget: Run, bindings: Variables = {},
  progress?: Progress,
): Promise<Outcome> {
  const builder = new StateGraph<typeof State.spec, typeof State.State, typeof State.Update, string>(State);
  for (const task of tasks) {
    builder.addNode(task.key, async (state) => {
      if (++budget.steps > MAX_STEPS) {
        throw new WorkflowExecutionError("workflow_execution_error", "workflow step limit exceeded", task.reference);
      }
      const settle = (outcome: Outcome, next: string, endsWorkflow: boolean) => {
        const ended = outcome.ended || endsWorkflow;
        if (progress !== undefined) {
          progress.data = outcome.data;
          progress.context = outcome.context;
        }
        return { data: outcome.data, context: outcome.context, ended, next: ended ? END : next };
      };
      const outer: Variables = { ...bindings, context: state.context };
      if (task.flow.condition !== undefined && !holds(task, state.data, task.flow.condition, outer)) {
        // A skipped task keeps its data and context but still follows its own transition.
        return settle({ data: state.data, context: state.context, ended: false }, task.next, task.endsWorkflow);
      }
      enforceSchema(task.flow.inputSchema, state.data, `task ${task.name} input`, task.reference);
      const data = task.flow.from === undefined ? structuredClone(state.data) : evaluateSlot(task, state.data, task.flow.from, outer);
      const vars: Variables = { ...outer, input: data };
      if (task.problem !== undefined) {
        const message = task.problem.detail || task.problem.title || task.problem.type;
        throw new WorkflowExecutionError("workflow_execution_error", String(message), task.reference, task.problem);
      }
      let next = task.next;
      let endsWorkflow = task.endsWorkflow;
      let result: Outcome;
      if (task.attempt !== undefined) {
        const reached: Progress = { data, context: state.context };
        try {
          result = await runScope(task.attempt, data, state.context, budget, bindings, reached);
        } catch (error) {
          const handler = task.handler!;
          if (!(error instanceof WorkflowExecutionError) || error instanceof UnresolvedActionError || (error.problem === undefined && error.catchView === undefined) || !catchMatches(handler.filter, error)) throw error;
          // The handler continues from the last task that completed directly in `try`.
          result = await runScope(handler.children, reached.data, reached.context, budget, bindings);
          if (handler.next !== undefined) {
            next = handler.next;
            endsWorkflow = handler.endsWorkflow === true;
          }
        }
      } else if (task.cases !== undefined || task.fallback !== undefined) {
        const chosen = selectCase(task, data, vars);
        if (chosen !== undefined) {
          next = chosen.next;
          endsWorkflow = chosen.endsWorkflow;
        }
        result = { data, context: state.context, ended: false };
      } else if (task.loop !== undefined) {
        const loop = task.loop;
        const source = evaluateSlot(task, data, loop.source, vars);
        if (!Array.isArray(source)) {
          throw new WorkflowExecutionError("workflow_semantic_error", "for.in must evaluate to an array", task.reference, {}, {
            type: VALIDATION_ERROR_TYPE, status: 400,
            title: "workflow_semantic_error", detail: "for.in must evaluate to an array",
          });
        }
        result = { data, context: state.context, ended: false };
        for (const [index, item] of source.entries()) {
          const own: Variables = { [loop.each]: item, [loop.at]: index };
          // Observed core behavior: `.` is the data the loop task received, not the running data.
          if (loop.guard !== undefined && !holds(task, data, loop.guard, { ...vars, context: result.context, ...own })) break;
          result = await runScope(loop.children, result.data, result.context, budget, { ...bindings, ...own });
          if (result.ended) break;
        }
      } else if (task.branches !== undefined) {
        const settled = await Promise.allSettled(task.branches.map((branch) => runScope(branch, data, state.context, budget, bindings)));
        const failed = settled.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
        if (failed !== undefined) throw failed.reason;
        // Branch contexts are discarded; only the fork's own `export` can change the context.
        result = { data: settled.map((outcome) => (outcome as PromiseFulfilledResult<Outcome>).value.data), context: state.context, ended: false };
      } else if (task.children !== undefined) {
        result = await runScope(task.children, data, state.context, budget, bindings);
      } else if (task.completion !== undefined) {
        result = { data: await callModel(task, data, vars, budget), context: state.context, ended: false };
      } else {
        result = { data: task.dynamic ? evaluateSlot(task, data, task.value!, vars) : structuredClone(task.value!), context: state.context, ended: false };
      }
      const after: Variables = { ...vars, context: result.context };
      const output = task.flow.as === undefined ? result.data : evaluateSlot(task, result.data, task.flow.as, after);
      enforceSchema(task.flow.outputSchema, output, "task output", task.reference);
      const context = task.flow.exported === undefined ? result.context : evaluateSlot(task, output, task.flow.exported, { ...after, output });
      enforceSchema(task.flow.exportSchema, context, "task export", task.reference);
      return settle({ data: output, context, ended: result.ended }, next, endsWorkflow);
    });
    builder.addConditionalEdges(task.key, (state) => state.next,
      Object.fromEntries([...tasks.map((item) => item.key), END].map((key) => [key, key])));
  }
  builder.addEdge(START, tasks[0].key);
  const result = await builder.compile().invoke(
    { data: structuredClone(input), context: structuredClone(inherited), next: END, ended: false },
    { recursionLimit: MAX_STEPS + 2 });
  return { data: result.data, context: result.context, ended: result.ended };
}

const DEFAULT_WORKFLOW = {
  document: { dsl: "1.0.3", namespace: "open-workflow-agent", name: "default-agent", version: "1.0.0" },
  do: [{ respond: { call: AGENT_CALL } }],
};

export function literalExecutionCapabilities() {
  return {
    engine: "langgraph-js", experimental: true, dsl: "1.0.3",
    tasks: ["set", "do", "raise", "try", "fork", "switch", "for", "call"], transitions: ["continue", "exit", "end", "scope_task_name"],
    expressions: true, expressionScope: ["set", "switch.when", "for.in", "while", "if", "input.from", "output.as", "export.as"], jq: "1.8.2", dataSchemas: "inline-2020-12-subset", catalogCalls: false,
    calls: [MODEL_CALL, AGENT_CALL], agentTools: false, callsRequire: "host_model", nativeExtensions: [],
    persistence: false, recovery: false, publicInvocationIdentity: false,
    maxTasks: MAX_TASKS, maxSteps: MAX_STEPS, maxScopeDepth: MAX_SCOPE_DEPTH, maxValueBytes: MAX_VALUE_BYTES,
  } as const;
}

/** Experimental literal-only execution component; no public plan or durable handle. */
export async function executeLiteralWorkflow(
  source: string | undefined, input: unknown,
  /** Without `model`, a workflow that calls one is rejected before it starts. */
  options: Readonly<{ model?: WorkflowModel; modelTimeoutMs?: number; agentInstruction?: string }> = {},
): Promise<{ status: "completed"; output: Json }> {
  const modelTimeoutMs = options.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  if (!Number.isInteger(modelTimeoutMs) || modelTimeoutMs <= 0 || modelTimeoutMs > MAX_MODEL_TIMEOUT_MS) {
    throw new RangeError("modelTimeoutMs is outside its bound");
  }
  const agentInstruction = options.agentInstruction ?? DEFAULT_AGENT_INSTRUCTION;
  if (typeof agentInstruction !== "string" || Buffer.byteLength(agentInstruction, "utf8") > MAX_AGENT_INSTRUCTION_BYTES) {
    throw new RangeError("agentInstruction is outside its bound");
  }
  const model = options.model;
  await loadExpressions();
  const definition = await loadWorkflowDefinition(source ?? JSON.stringify(DEFAULT_WORKFLOW));
  // Admission of the complete definition precedes graph construction and execution.
  if (Object.keys(definition).some((field) => !["document", "do", "input", "output"].includes(field))) reject("/");
  const document = definition.document as Record<string, unknown>;
  const metadata = object(document.metadata) ? document.metadata : undefined;
  const owa = metadata !== undefined && object(metadata.owa) ? metadata.owa : undefined;
  if (owa?.nativeExtensions !== undefined || owa?.nativeExtensionData !== undefined) reject("/document/metadata/owa");
  const from = compileDataSlot(definition, "input", "from", "", []);
  const as = compileDataSlot(definition, "output", "as", "", ["context"]);
  const inputSchema = compileDataSchema(definition, "input", "");
  const outputSchema = compileDataSchema(definition, "output", "");
  const tasks = compileScope(definition.do, "/do", { tasks: 0, modelCalls: model !== undefined });
  const selectedInput = bounded(input, "/input");
  try {
    // A failure in either workflow-level slot belongs to no task, so it has no instance.
    enforceSchema(inputSchema, selectedInput, "workflow input", "");
    const start = from === undefined ? selectedInput : evaluateSlot({ reference: "" }, selectedInput, from, {});
    const result = await runScope(tasks, start, start, { steps: 0, modelTimeoutMs, agentInstruction, ...(model === undefined ? {} : { model }) });
    const output = as === undefined ? structuredClone(result.data)
      : evaluateSlot({ reference: "" }, result.data, as, { context: result.context });
    enforceSchema(outputSchema, output, "workflow output", "");
    return { status: "completed", output };
  } catch (error) {
    if (error instanceof WorkflowExecutionError) throw error;
    throw new WorkflowExecutionError("workflow_execution_error", "native JavaScript workflow execution failed", "/do");
  }
}
