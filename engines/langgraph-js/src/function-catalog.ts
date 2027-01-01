import { createHash } from "node:crypto";

import { sourceJson } from "./json-text.js";
import { CATALOG_CALL, isVersion } from "./reusable.js";
import { loadWorkflowDefinition, parseWorkflowDocument, sourceValue, WorkflowDefinitionError } from "./workflow-definition.js";

type Fields = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

const MAX_FUNCTIONS = 256;
const MAX_FUNCTIONS_BYTES = 16 * 1024 * 1024;
/** What a catalog function may be: one call of a protocol. It can neither run a program nor call further functions. */
const PROTOCOLS = new Set(["http", "mcp", "a2a", "openapi"]);
/** Fields of a call that hold data of the application, where any name is allowed. */
const DATA_FIELDS = new Set([
  "body", "arguments", "parameters", "params", "message", "input", "query", "metadata", "example", "examples", "default", "components", "paths", "responses",
]);

/** A document `function.yaml` of the host: `value` keeps numbers as the source writes them. */
type CatalogFunction = Readonly<{ definition: Fields; value: Fields; digest: string }>;
/** A function that a workflow calls, and where it comes from. */
export type ImportedFunction = Readonly<{ definition: Fields; record: string }>;
export type FunctionDocuments = ReadonlyMap<string, CatalogFunction>;

export class CatalogError extends Error {
  constructor(readonly code: "unsupported_workflow_feature" | "workflow_schema_error" | "tool_error", message: string, readonly details: Record<string, string>) {
    super(message);
  }
}

/** An `https` address without credentials, or nothing. */
function secureAddress(address: string): URL | undefined {
  const url = URL.parse(address);
  return url?.protocol === "https:" && url.username === "" && url.password === "" ? url : undefined;
}

/** Whether a call would send credentials of its own. */
export function hasCredentials(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasCredentials);
  return isObject(value) && Object.entries(value).some(([name, item]) =>
    !DATA_FIELDS.has(name) && (["authorization", "proxy-authorization", "cookie"].includes(name.toLowerCase()) || hasCredentials(item)));
}

/** Whether all addresses of a call are `https`, now that its expressions have values. */
export function hasOnlySecureAddresses(value: unknown, name?: string): boolean {
  if (Array.isArray(value)) return value.every((item) => hasOnlySecureAddresses(item, name));
  if (isObject(value)) return Object.entries(value).every(([key, item]) => DATA_FIELDS.has(key) || key === "headers" || hasOnlySecureAddresses(item, key));
  return typeof value !== "string" || name === undefined || !["endpoint", "server", "uri", "url"].includes(name) || secureAddress(value) !== undefined;
}

/** The function documents of the host by their address. One that no workflow could use is refused. */
export async function admitFunctions(functions: Readonly<Record<string, string>>): Promise<FunctionDocuments> {
  const entries = Object.entries(functions);
  if (entries.length > MAX_FUNCTIONS || entries.some(([, source]) => typeof source !== "string")
    || entries.reduce((size, [, source]) => size + Buffer.byteLength(source, "utf8"), 0) > MAX_FUNCTIONS_BYTES) throw new RangeError("catalogFunctions is outside its bound");
  const admitted = new Map<string, CatalogFunction>();
  for (const [address, source] of entries) {
    if (secureAddress(address)?.href !== address || address.includes("#")) throw new TypeError("catalogFunctions needs exact https addresses without a fragment or credentials");
    try {
      const definition = parseWorkflowDocument(source);
      if (!isObject(definition) || !PROTOCOLS.has(definition.call as string)) throw new WorkflowDefinitionError("external catalog function must use a supported protocol call");
      if (isObject(definition.with) && Object.hasOwn(definition.with, "$ref")) throw new WorkflowDefinitionError("external catalog function references are disabled");
      if (hasCredentials(definition.with)) throw new WorkflowDefinitionError("external catalog function authorization headers are disabled");
      const document = { dsl: "1.0.3", namespace: "catalog", name: "function", version: "1.0.0" };
      await loadWorkflowDefinition(JSON.stringify({ document, do: [{ function: definition }] }));
      admitted.set(address, { definition, value: sourceValue(source) as Fields, digest: createHash("sha256").update(source, "utf8").digest("hex") });
    } catch (error) {
      if (error instanceof WorkflowDefinitionError) error.message = `catalogFunctions[${address}]: ${error.message}`;
      throw error;
    }
  }
  return admitted;
}

/** Where a catalog keeps a function: the layout of the specification, with its rules for GitHub and GitLab. */
function functionAddress(endpoint: string, name: string, version: string): string {
  const url = new URL(endpoint);
  const path = `functions/${name}/${version}/function.yaml`;
  if (url.hostname === "github.com") {
    const segments = url.pathname.split("/").filter((segment) => segment !== "");
    if (segments.length < 2) throw new CatalogError("workflow_schema_error", "GitHub catalog endpoint must include owner and repository", {});
    const tree = segments.indexOf("tree");
    const branch = tree >= 0 && tree + 1 < segments.length ? segments.slice(tree + 1).join("/") : "main";
    return `https://raw.githubusercontent.com/${segments[0]}/${segments[1]}/refs/heads/${branch}/${path}`;
  }
  const base = endpoint.replace(/\/+$/, "");
  if (url.hostname === "gitlab.com") {
    const at = base.indexOf("/-/tree/");
    return at < 0 ? `${base}/-/raw/main/${path}` : `${base.slice(0, at)}/-/raw/${base.slice(at + "/-/tree/".length)}/${path}`;
  }
  return new URL(path, `${base}/`).href;
}

/** The catalogs that one workflow declares. Nothing is fetched: the host has given every function. */
export class FunctionCatalogs {
  readonly #endpoints = new Map<string, string>();
  readonly #imports = new Map<string, ImportedFunction>();
  readonly #use: Fields;

  /** `source` is the workflow with its numbers as written, for what its functions take from it. */
  constructor(source: unknown, private readonly documents: FunctionDocuments) {
    this.#use = isObject(source) && isObject(source.use) ? source.use : {};
    const { catalogs } = this.#use;
    for (const [alias, { endpoint }] of Object.entries((catalogs ?? {}) as Readonly<Record<string, { endpoint: unknown }>>)) {
      if (alias === "default") throw new CatalogError("unsupported_workflow_feature", "explicit external catalog alias 'default' cannot shadow the runtime catalog", {});
      if (isObject(endpoint) && Object.hasOwn(endpoint, "authentication")) {
        throw new CatalogError("workflow_schema_error", "workflow catalog authentication is not allowed; configure credentials in deployment", {});
      }
      const address = isObject(endpoint) ? endpoint.uri : endpoint;
      if (typeof address !== "string") throw new CatalogError("workflow_schema_error", `external catalog '${alias}' requires an endpoint URI`, {});
      if (secureAddress(address) === undefined) throw new CatalogError("unsupported_workflow_feature", "external catalogs require absolute HTTPS endpoints", { endpoint: address });
      this.#endpoints.set(alias, address);
    }
  }

  /** The function of `name:version@catalog`, or nothing if `call` has another form or names the catalog of the runtime. */
  find(call: string): ImportedFunction | undefined {
    const [, name, version, alias] = CATALOG_CALL.exec(call) ?? [];
    if (alias === undefined || alias === "default" || !isVersion(version)) return undefined;
    const known = this.#imports.get(call);
    if (known !== undefined) return known;
    const endpoint = this.#endpoints.get(alias);
    if (endpoint === undefined) throw new CatalogError("unsupported_workflow_feature", `catalog '${alias}' is not deployment-trusted`, { function: call });
    const resource = functionAddress(endpoint, name, version);
    const document = this.documents.get(resource);
    if (document === undefined) throw new CatalogError("tool_error", "external catalog function is not in the catalogFunctions of the host", { function: call });
    const { definition, value, digest } = document;
    // Of what the caller defines in `use`, a function can name time limits. Admission has checked that they exist.
    const limits = this.#use.timeouts as Fields | undefined;
    const resolved = typeof value.timeout === "string" && limits !== undefined && Object.hasOwn(limits, value.timeout) ? { ...value, timeout: limits[value.timeout] } : value;
    const imported = { definition, record: sourceJson({ reference: call, resource, digest, definition: value, executionDefinition: resolved }) };
    this.#imports.set(call, imported);
    return imported;
  }

  /** What the called functions add to the fingerprint, as in core. */
  records(): string[] {
    return [...this.#imports].sort(([left], [right]) => (left < right ? -1 : 1)).map(([, { record }]) => record);
  }
}
