import { ExpressionFailure, hasExpression, type Json, literalSegments } from "./expressions.js";
import { hasTemplate, isObject, percentEncoded, scalarText } from "./http-call.js";

// Open Workflow 1.0.3, "URI Template". A name is taken as it is: a dot is a part of it, not a path into the data.
const VARIABLE = /\{([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\}/g;

/** Where each call has its addresses. */
const ADDRESSES: Readonly<Record<string, readonly (readonly string[])[]>> = {
  http: [["endpoint"], ["endpoint", "uri"]],
  openapi: [["document", "endpoint"]],
  mcp: [["transport", "http", "endpoint"], ["transport", "http", "endpoint", "uri"]],
  a2a: [["server"], ["server", "uri"], ["agentCard", "endpoint"]],
};

/** Whether the form of an address is supported: only `{name}`, and not together with expressions. */
export function admitsTemplate(address: string): boolean {
  if (!hasExpression(address)) return !hasTemplate(address.replace(VARIABLE, ""));
  try {
    return !literalSegments(address).some(hasTemplate);
  } catch (error) {
    if (error instanceof ExpressionFailure) return true; // The expression itself is wrong, which its own check reports.
    throw error;
  }
}

/**
 * Fills in the addresses of a call. Only an address that the workflow has written out is a template.
 * One that an expression has computed stays as it is, and the call refuses braces in it.
 */
export function fillAddresses(call: string, payload: Json, source: Json | undefined, data: Json): Json {
  let filled = payload;
  for (const path of ADDRESSES[call] ?? []) {
    const written = path.reduce(field, source);
    const value = path.reduce(field, payload as Json | undefined);
    if (typeof value !== "string" || value !== written || hasExpression(value) || !hasTemplate(value)) continue;
    filled = replaced(filled, path, fill(value, data));
  }
  return filled;
}

const field = (value: Json | undefined, name: string): Json | undefined => (isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined);

const replaced = (value: Json, [name, ...rest]: readonly string[], text: string): Json => (
  name === undefined ? text : { ...(value as { [key: string]: Json }), [name]: replaced((value as { [key: string]: Json })[name], rest, text) }
);

function fill(template: string, data: Json): string {
  return template.replace(/[^/?#]+/g, (part) => {
    const filled = part.replace(VARIABLE, (_, name: string) => valueText(name, field(data, name)));
    // A URL drops such a segment, and would then reach another path.
    if (filled !== part && [".", ".."].includes(filled.toLowerCase().replaceAll("%2e", "."))) throw failure("endpoint template value would change the path");
    return filled;
  });
}

function valueText(name: string, value: Json | undefined): string {
  if (value === undefined) return "";
  if (value === null || typeof value !== "object") {
    try {
      return percentEncoded(scalarText(value));
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
    }
  }
  throw failure(`endpoint template needs text, a number, a boolean or null: ${name}`);
}

const failure = (message: string) => new ExpressionFailure(message, "invalid_endpoint_value");
