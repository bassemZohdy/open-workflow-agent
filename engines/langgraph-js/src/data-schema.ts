/**
 * JSON Schema 2020-12 validation for task and workflow data.
 *
 * Core reports one violation: the first one after sorting by data path, visiting keywords in sorted
 * order. This validator reproduces that choice, so both runtimes return the same error. Dynamic scope,
 * and what could give another result here than in core are rejected at admission
 * instead of being approximated or ignored.
 */
import type { Json } from "./expressions.js";
import { compilePattern, type Pattern, PatternError } from "./pattern.js";

type SchemaObject = { readonly [key: string]: Json };
export type Violation = Readonly<{ path: string; validator: string }>;
type Issue = { path: string[]; validator: string };

const DIALECT = "https://json-schema.org/draft/2020-12/schema";
const TYPES = ["array", "boolean", "integer", "null", "number", "object", "string"];
const MAX_EVALUATIONS = 100_000;
/** For the patterns of one validation. */
const MAX_PATTERN_STEPS = 10_000_000;

/**
 * `path` is the position core reports, which starts with the address of a document of the host. Of a
 * malformed schema (`invalid`) it is only the document. `target` is a reference to something else than a schema.
 * `outside` tells that the reference at `path` is to another document.
 */
export class DataSchemaError extends Error {
  constructor(readonly reason: "invalid" | "unsupported" | "reference" | "target" | "conflict" | "limit", readonly path = "", readonly outside = false) {
    super(reason);
    this.name = "DataSchemaError";
  }
}

function mapping(value: unknown): value is SchemaObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function byCodePoint(left: string, right: string): number {
  const a = [...left];
  const b = [...right];
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return a[index].codePointAt(0)! - b[index].codePointAt(0)!;
  }
  return a.length - b.length;
}

function byPath(left: Issue, right: Issue): number {
  for (let index = 0; index < Math.min(left.path.length, right.path.length); index++) {
    const order = byCodePoint(left.path[index], right.path[index]);
    if (order !== 0) return order;
  }
  return left.path.length - right.path.length;
}

function equal(left: Json, right: Json): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => equal(item, right[index]));
  }
  if (mapping(left) && mapping(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
      && keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]));
  }
  return left === right;
}

/** The value that a reference within the document points to. */
export function resolve(root: Json, reference: string): Json | undefined {
  if (reference === "#") return root;
  if (!reference.startsWith("#/")) return undefined;
  let fragment: string;
  try {
    fragment = decodeURIComponent(reference.slice(2));
  } catch {
    return undefined;
  }
  let current: Json = root;
  for (const raw of fragment.split("/")) {
    const token = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token) || Number(token) >= current.length) return undefined;
      current = current[Number(token)];
    } else if (mapping(current) && Object.hasOwn(current, token)) current = current[token];
    else return undefined;
  }
  return current;
}

const isString = (value: Json) => typeof value === "string";
const isBoolean = (value: Json) => typeof value === "boolean";
const isNumber = (value: Json) => typeof value === "number";
const isCount = (value: Json) => Number.isInteger(value) && (value as number) >= 0;
const isStringSet = (value: Json) => Array.isArray(value) && value.every(isString) && new Set(value).size === value.length;

/** Value checks from the 2020-12 metaschema for keywords that hold no subschema. */
const PLAIN: Readonly<Record<string, (value: Json) => boolean>> = {
  $schema: isString, $ref: isString, $anchor: (value) => typeof value === "string" && /^[a-z_][\w.-]*\n?$/i.test(value), $comment: isString, title: isString, description: isString, format: isString, pattern: isString,
  contentEncoding: isString, contentMediaType: isString,
  deprecated: isBoolean, readOnly: isBoolean, writeOnly: isBoolean, uniqueItems: isBoolean,
  default: () => true, const: () => true, examples: Array.isArray, enum: Array.isArray,
  type: (value) => (Array.isArray(value) ? value.length > 0 && isStringSet(value) : isString(value))
    && [value].flat().every((name) => TYPES.includes(name as string)),
  required: isStringSet,
  dependentRequired: (value) => mapping(value) && Object.values(value).every(isStringSet),
  maximum: isNumber, minimum: isNumber, exclusiveMaximum: isNumber, exclusiveMinimum: isNumber,
  multipleOf: (value) => isNumber(value) && (value as number) > 0,
  maxLength: isCount, minLength: isCount, maxItems: isCount, minItems: isCount,
  maxContains: isCount, minContains: isCount, maxProperties: isCount, minProperties: isCount,
};
const SINGLE = [
  "additionalProperties", "contains", "contentSchema", "else", "if", "items", "not", "propertyNames", "then", "unevaluatedItems",
  "unevaluatedProperties",
];
const LISTS = ["allOf", "anyOf", "oneOf", "prefixItems"];
const MAPS = ["$defs", "dependentSchemas", "patternProperties", "properties"];
/** Core reports the first name in the order of the data. With one of these alone, the order does not matter. */
const NAME_RULES = ["anyOf", "const", "enum", "maxLength", "minLength", "not", "oneOf", "pattern"];
/** Applicators that look at the same value again: a reference cycle through these never ends. */
const IN_PLACE = ["not", "if", "then", "else", "allOf", "anyOf", "oneOf", "dependentSchemas"];

function pointer(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

/**
 * A schema with an address of its own: a document, or a part of one that has an `$id`. `uri` is where the
 * host has the document and starts every position in it; the inline schema has "". References start from `base`.
 */
type Resource = Readonly<{ uri: string; base: string; root: Json; anchors: Map<string, SchemaObject> }>;

/** Where each schema stands. Data such as `const` is not in here, and an `$id` or `$anchor` in it means nothing. */
const places = new WeakMap<SchemaObject, Readonly<{ resource: Resource; path: string }>>();
const resourcesOf = new WeakMap<SchemaObject, readonly Resource[]>();
/** What each `$ref` of an admitted schema refers to. */
const links = new WeakMap<SchemaObject, Json>();

/** An absolute address that every library writes in the same way. */
const PLAIN_ID = /^[a-z][a-z0-9+.-]*:[\w.~:/@!$&'()*+,;=%?-]*[\w/]$/;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** The address that a reference means, or `undefined` if libraries could read it in different ways. */
function absolute(base: string, reference: string): string | undefined {
  if (HAS_SCHEME.test(reference)) return reference;
  if (!/^\/?[\w.~-]+(?:\/[\w.~-]+)*\/?(?:#.*)?$/s.test(reference)) return undefined;
  return /^https?:\/\/[^/?]+(?:\/[^/?]+)*\/?(?:\?.*)?$/.test(base) ? new URL(reference, base).href : undefined;
}

/** `undefined` for an `$id` that is not supported. */
function addressOf(base: string, id: string): string | undefined {
  const address = absolute(base, id);
  return address !== undefined && PLAIN_ID.test(address) ? address : undefined;
}

/** All resources of a document, itself first. */
function resourcesIn(uri: string, root: Json): readonly Resource[] {
  if (!mapping(root)) return [{ uri, base: uri, root, anchors: new Map() }];
  const known = resourcesOf.get(root);
  if (known !== undefined) return known;
  const resources: Resource[] = [];
  const walk = (schema: Json, path: string, outer?: Resource): void => {
    if (!mapping(schema)) return;
    let resource = outer;
    if (resource === undefined || typeof schema.$id === "string") {
      const base = outer?.base ?? uri;
      resource = { uri, base: typeof schema.$id === "string" ? addressOf(base, schema.$id) ?? "" : base, root: schema, anchors: new Map() };
      resources.push(resource);
    }
    places.set(schema, { resource, path });
    if (typeof schema.$anchor === "string") resource.anchors.set(schema.$anchor, schema);
    for (const [key, value] of Object.entries(schema)) {
      if (SINGLE.includes(key)) walk(value, `${path}/${key}`, resource);
      else if (LISTS.includes(key) ? Array.isArray(value) : MAPS.includes(key) && mapping(value)) {
        for (const [name, item] of Object.entries(value as SchemaObject)) walk(item, `${path}/${pointer(key)}/${pointer(name)}`, resource);
      }
    }
  };
  walk(root, uri);
  resourcesOf.set(root, resources);
  return resources;
}

/**
 * The schema documents that the host passes, by their exact address. Nothing is fetched. One object
 * belongs to one workflow: like core, a workflow cannot use two schemas that claim the same address.
 */
export class SchemaDocuments {
  /** The schemas that have been checked, and those from which every chain of references ends. */
  readonly seen = new Set<Json>();
  readonly done = new Set<Json>();
  /** The addresses of the documents that the schemas use. */
  readonly opened = new Set<string>();
  private readonly claims = new Map<string, Json>();

  constructor(private readonly documents: ReadonlyMap<string, Json> = new Map()) {}

  open(uri: string): Resource | undefined {
    const root = this.documents.get(uri);
    if (root === undefined) return undefined;
    this.opened.add(uri);
    const resources = resourcesIn(uri, root);
    for (const [address, schema] of [[uri, root] as const, ...resources.map((resource) => [resource.base, resource.root] as const)]) {
      const other = this.claims.get(address);
      if (other !== undefined && !equal(other, schema)) throw new DataSchemaError("conflict", address);
      if (address !== "") this.claims.set(address, schema);
    }
    return resources[0];
  }

  claimed(address: string): boolean {
    return this.claims.has(address);
  }
}

/** Reject a schema before execution, with all documents of the host that it refers to. */
export function admitDataSchema(root: Json, documents = new SchemaDocuments()): void {
  const { seen, done } = documents;
  const found: Json[] = [];
  const deferred: DataSchemaError[] = [];
  const inline = resourcesIn("", root);
  /** `position` and `owner` are for data that a reference uses as a schema; any other schema has its place. */
  const visit = (schema: Json, position: string, owner: Resource): void => {
    if (typeof schema === "boolean") return;
    const invalid = () => new DataSchemaError("invalid", owner.uri);
    if (!mapping(schema)) throw invalid();
    if (seen.has(schema)) return;
    const { resource, path } = places.get(schema) ?? { resource: owner, path: position };
    seen.add(schema);
    found.push(schema);
    const admitPattern = (source: string, at: string): void => {
      try {
        compilePattern(source);
      } catch (error) {
        if (!(error instanceof PatternError)) throw error;
        if (error.reason === "invalid") throw invalid();
        deferred.push(new DataSchemaError("unsupported", at));
      }
    };
    for (const [key, value] of Object.entries(schema)) {
      const at = `${path}/${pointer(key)}`;
      if (Object.hasOwn(PLAIN, key)) {
        if (!PLAIN[key](value)) throw invalid();
        if (key === "pattern") admitPattern(value as string, at);
      } else if (key === "$id") {
        if (typeof value !== "string" || !/^[^#]*#?\n?$/.test(value)) throw invalid();
        if (schema !== resource.root || resource.base === "") deferred.push(new DataSchemaError("unsupported", at));
      } else if (SINGLE.includes(key)) visit(value, at, resource);
      else if (LISTS.includes(key)) {
        if (!Array.isArray(value) || value.length === 0) throw invalid();
        value.forEach((item, index) => visit(item, `${at}/${index}`, resource));
      } else if (MAPS.includes(key)) {
        if (!mapping(value)) throw invalid();
        for (const [name, item] of Object.entries(value)) {
          if (key === "patternProperties") admitPattern(name, `${at}/${pointer(name)}`);
          visit(item, `${at}/${pointer(name)}`, resource);
        }
      } else deferred.push(new DataSchemaError("unsupported", at));
      if (key === "propertyNames" && mapping(value) && (Object.keys(value).length > 1 || !NAME_RULES.includes(Object.keys(value)[0] ?? "not"))) {
        deferred.push(new DataSchemaError("unsupported", at));
      }
      // Core takes the last of two equal names, in the order of the document.
      if (key === "$anchor" && resource.anchors.get(value as string) !== schema) deferred.push(new DataSchemaError("unsupported", at));
      if (key === "$schema" && String(value).replace(/#+$/, "") !== DIALECT) deferred.push(new DataSchemaError("unsupported", at));
      if (key === "$ref" && isString(value)) {
        const reference = value as string;
        const local = resource.uri === "" ? inline : resourcesIn(resource.uri, documents.open(resource.uri)!.root);
        const address = absolute(resource.base, reference)?.split("#", 1)[0];
        const other = reference.startsWith("#") ? resource : address === undefined ? undefined
          : local.find((item) => item.base === address) ?? documents.open(address);
        if (other === undefined) {
          deferred.push(new DataSchemaError("unsupported", at));
          continue;
        }
        const fragment = reference.includes("#") ? reference.slice(reference.indexOf("#")) : "#";
        const referred = other.anchors.get(fragment.slice(1)) ?? resolve(other.root, fragment);
        const outside = other.uri !== resource.uri;
        const usable = typeof referred === "boolean" || mapping(referred);
        if (!usable) deferred.push(new DataSchemaError(referred === undefined || (!outside && resource.uri === "") ? "reference" : "target", at, outside));
        // The whole document must be valid, as in core, and not only what the reference uses.
        if (outside) visit(other.root, other.uri, other);
        if (!usable) continue;
        // In data below another `$id`, core would start from that one.
        if (mapping(referred) && !places.has(referred) && (outside ? resourcesIn(other.uri, other.root) : local).length > 1) deferred.push(new DataSchemaError("unsupported", at));
        links.set(schema, referred);
        visit(referred, `${mapping(other.root) ? places.get(other.root)!.path : other.uri}${fragment.slice(1)}`, other);
      }
    }
  };
  visit(root, "", inline[0]);
  // A malformed schema is reported first, as in core.
  if (deferred.length > 0) throw deferred[0];
  for (const [index, { base, root: part }] of inline.entries()) {
    if (base !== "" && (documents.claimed(base) || inline.findIndex((item) => item.base === base) !== index)) {
      throw new DataSchemaError("unsupported", `${places.get(part as SchemaObject)!.path}/$id`);
    }
  }

  const follow = (schema: Json, active: ReadonlySet<Json>): void => {
    if (!mapping(schema) || done.has(schema)) return;
    if (active.has(schema)) throw new DataSchemaError("unsupported");
    const next = new Set(active).add(schema);
    if (schema.$ref !== undefined) follow(links.get(schema)!, next);
    for (const key of IN_PLACE) {
      const value = schema[key];
      if (value === undefined) continue;
      const children = LISTS.includes(key) ? value as Json[] : MAPS.includes(key) ? Object.values(value as SchemaObject) : [value];
      for (const child of children) follow(child, next);
    }
    done.add(schema);
  };
  for (const schema of found) follow(schema, new Set());
}

function hasType(value: Json, name: string): boolean {
  switch (name) {
    case "array": return Array.isArray(value);
    case "object": return mapping(value);
    case "null": return value === null;
    case "integer": return Number.isInteger(value);
    default: return typeof value === name;
  }
}

/** The violation core reports for an admitted schema, or `undefined` when the value is valid. */
export function firstViolation(root: Json, data: Json): Violation | undefined {
  let evaluations = 0;
  let steps = 0;
  const patterns = new Map<string, Pattern>();
  const matches = (source: string, text: string): boolean => {
    const pattern = patterns.get(source) ?? compilePattern(source);
    patterns.set(source, pattern);
    return pattern(text, () => {
      if (++steps > MAX_PATTERN_STEPS) throw new DataSchemaError("limit");
    });
  };
  const valid = (schema: Json, value: Json) => check(schema, value, []).length === 0;

  // Observed core behavior: a child schema that is literally `false` reports its parent's path.
  const child = (schema: Json, value: Json, path: string[], key: string) => check(schema, value, schema === false ? path : [...path, key]);

  function check(schema: Json, value: Json, path: string[]): Issue[] {
    if (++evaluations > MAX_EVALUATIONS) throw new DataSchemaError("limit");
    // Core renders the absent keyword of a `false` schema as "None".
    if (typeof schema === "boolean") return schema ? [] : [{ path, validator: "None" }];
    const rules = schema as SchemaObject;
    const issues: Issue[] = [];
    for (const key of Object.keys(rules).sort(byCodePoint)) issues.push(...apply(key, rules[key], rules, value, path));
    return issues;
  }

  /** The subschemas that also decide what is evaluated, when they apply to the value. */
  function* applied(rules: SchemaObject, value: Json): Generator<Json> {
    if (rules.$ref !== undefined) yield links.get(rules)!;
    if (rules.if !== undefined) {
      const holds = valid(rules.if, value);
      if (holds) yield rules.if;
      const branch = holds ? rules.then : rules.else;
      if (branch !== undefined) yield branch;
    }
    for (const key of ["allOf", "oneOf", "anyOf"]) for (const item of (rules[key] ?? []) as Json[]) if (valid(item, value)) yield item;
  }

  function evaluatedItems(schema: Json, list: Json[]): Set<number> {
    const found = new Set<number>();
    if (!mapping(schema)) return found;
    if (++evaluations > MAX_EVALUATIONS) throw new DataSchemaError("limit");
    if (schema.items !== undefined) return new Set(list.keys());
    for (const index of ((schema.prefixItems ?? []) as Json[]).keys()) found.add(index);
    for (const rule of [schema.contains, schema.unevaluatedItems]) {
      if (rule !== undefined) list.forEach((item, index) => valid(rule, item) && found.add(index));
    }
    for (const item of applied(schema, list)) for (const index of evaluatedItems(item, list)) found.add(index);
    return found;
  }

  function evaluatedNames(schema: Json, fields: SchemaObject): Set<string> {
    const found = new Set<string>();
    if (!mapping(schema)) return found;
    if (++evaluations > MAX_EVALUATIONS) throw new DataSchemaError("limit");
    const names = Object.keys(fields);
    const { properties = {}, patternProperties = {}, dependentSchemas = {} } = schema as Record<string, SchemaObject>;
    for (const name of names) {
      if (Object.hasOwn(properties, name) || Object.keys(patternProperties).some((source) => matches(source, name))) found.add(name);
    }
    for (const rule of [schema.additionalProperties, schema.unevaluatedProperties]) {
      if (rule !== undefined) for (const name of names) if (valid(rule, fields[name])) found.add(name);
    }
    const dependent = Object.entries(dependentSchemas).filter(([name]) => Object.hasOwn(fields, name)).map(([, item]) => item);
    for (const item of [...dependent, ...applied(schema, fields)]) for (const name of evaluatedNames(item, fields)) found.add(name);
    return found;
  }

  function apply(key: string, rule: Json, rules: SchemaObject, value: Json, path: string[]): Issue[] {
    const fail = (failed: boolean, validator = key): Issue[] => (failed ? [{ path, validator }] : []);
    const list = Array.isArray(value) ? value : undefined;
    const fields = mapping(value) ? value : undefined;
    const number = typeof value === "number" ? value : undefined;
    const limit = rule as number;
    switch (key) {
      case "$ref": return check(links.get(rules)!, value, path);
      case "type": return fail(![rule].flat().some((name) => hasType(value, name as string)));
      case "const": return fail(!equal(value, rule));
      case "enum": return fail(!(rule as Json[]).some((item) => equal(item, value)));
      case "minimum": return fail(number !== undefined && number < limit);
      case "maximum": return fail(number !== undefined && number > limit);
      case "exclusiveMinimum": return fail(number !== undefined && number <= limit);
      case "exclusiveMaximum": return fail(number !== undefined && number >= limit);
      case "multipleOf":
        return fail(number !== undefined && (Number.isInteger(limit) ? number % limit !== 0 : !Number.isInteger(number / limit)));
      case "minLength": return fail(typeof value === "string" && [...value].length < limit);
      case "maxLength": return fail(typeof value === "string" && [...value].length > limit);
      case "pattern": return fail(typeof value === "string" && !matches(rule as string, value));
      case "minItems": return fail(list !== undefined && list.length < limit);
      case "maxItems": return fail(list !== undefined && list.length > limit);
      case "uniqueItems":
        return fail(rule === true && list !== undefined && list.some((item, index) => list.slice(0, index).some((earlier) => {
          if (++evaluations > MAX_EVALUATIONS) throw new DataSchemaError("limit");
          return equal(earlier, item);
        })));
      case "minProperties": return fail(fields !== undefined && Object.keys(fields).length < limit);
      case "maxProperties": return fail(fields !== undefined && Object.keys(fields).length > limit);
      case "required": return fail(fields !== undefined && (rule as string[]).some((name) => !Object.hasOwn(fields, name)));
      case "dependentRequired":
        return fail(fields !== undefined && Object.entries(rule as SchemaObject).some(([name, needed]) =>
          Object.hasOwn(fields, name) && (needed as string[]).some((other) => !Object.hasOwn(fields, other))));
      case "dependentSchemas":
        return fields === undefined ? [] : Object.keys(rule as SchemaObject).sort(byCodePoint)
          .filter((name) => Object.hasOwn(fields, name)).flatMap((name) => check((rule as SchemaObject)[name], value, path));
      case "properties":
        return fields === undefined ? [] : Object.entries(rule as SchemaObject)
          .filter(([name]) => Object.hasOwn(fields, name)).flatMap(([name, item]) => child(item, fields[name], path, name));
      case "patternProperties":
        return fields === undefined ? [] : Object.keys(rule as SchemaObject).sort(byCodePoint)
          .flatMap((source) => Object.keys(fields).filter((name) => matches(source, name))
            .flatMap((name) => child((rule as SchemaObject)[source], fields[name], path, name)));
      case "propertyNames":
        return Object.keys(fields ?? {}).flatMap((name) => check(rule, name, path));
      case "additionalProperties": {
        if (fields === undefined) return [];
        const known = (rules.properties ?? {}) as SchemaObject;
        // Observed core behavior: an empty pattern that is the only one counts for none here.
        const sources = Object.keys((rules.patternProperties ?? {}) as SchemaObject).filter((source, _, all) => source !== "" || all.length > 1);
        const extras = Object.keys(fields).filter((name) => !Object.hasOwn(known, name) && !sources.some((source) => matches(source, name)));
        if (typeof rule === "boolean") return fail(!rule && extras.length > 0);
        return extras.flatMap((name) => child(rule, fields[name], path, name));
      }
      case "prefixItems":
        return (list ?? []).slice(0, (rule as Json[]).length).flatMap((item, index) => child((rule as Json[])[index], item, path, String(index)));
      case "items": {
        const prefix = ((rules.prefixItems ?? []) as Json[]).length;
        const rest = (list ?? []).slice(prefix);
        if (rule === false) return fail(rest.length > 0);
        return rest.flatMap((item, index) => child(rule, item, path, String(prefix + index)));
      }
      case "contains": {
        if (list === undefined) return [];
        const matches = list.filter((item) => valid(rule, item)).length;
        if (matches > ((rules.maxContains ?? list.length) as number)) return fail(true, "maxContains");
        return fail(matches < ((rules.minContains ?? 1) as number), matches === 0 ? key : "minContains");
      }
      case "unevaluatedItems": {
        if (list === undefined) return [];
        const evaluated = evaluatedItems(rules, list);
        return fail(list.some((_, index) => !evaluated.has(index)));
      }
      case "unevaluatedProperties": {
        if (fields === undefined) return [];
        const evaluated = evaluatedNames(rules, fields);
        return fail(Object.keys(fields).some((name) => !evaluated.has(name)));
      }
      case "allOf": return (rule as Json[]).flatMap((item) => check(item, value, path));
      case "anyOf": return fail(!(rule as Json[]).some((item) => valid(item, value)));
      case "oneOf": return fail((rule as Json[]).filter((item) => valid(item, value)).length !== 1);
      case "not": return fail(valid(rule, value));
      case "if": {
        const branch = valid(rule, value) ? rules.then : rules.else;
        return branch === undefined ? [] : check(branch, value, path);
      }
      default: return [];
    }
  }

  // Sorting is stable, so violations at one path keep their keyword order.
  const [first] = check(root, data, []).sort(byPath);
  return first === undefined ? undefined : { path: first.path.join("/") || "root", validator: first.validator };
}
