/**
 * The messages of A2A 1.0 as Protobuf JSON, which core reads and writes with the official Python SDK.
 *
 * `normalized` gives a message the form that the SDK gives it: names in camel case, no fields that have
 * their default value, dates in UTC. Unknown fields are refused. So are values that Python would convert,
 * such as text for a number.
 */
import type { Json } from "./expressions.js";
import { isObject, type JsonObject } from "./http-call.js";

/** `reason` is core's, for a message that a workflow sends. */
export class InvalidMessage extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

function need(condition: unknown, reason = "invalid_parameters"): asserts condition {
  if (!condition) throw new InvalidMessage(reason);
}

const MAX_DEPTH = 64;
const MAX_PARTS = 256;
const MAX_INT32 = 2 ** 31;

/** `?` marks a field that is kept if it has its default value, `[]` a list and `{}` a map from text. */
const TYPES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  SendMessageRequest: { tenant: "string", message: "Message", configuration: "SendMessageConfiguration", metadata: "Struct" },
  // Only `null` gets here as a push configuration. Any other is refused before.
  SendMessageConfiguration: { acceptedOutputModes: "string[]", taskPushNotificationConfig: "Struct", historyLength: "int32?", returnImmediately: "bool" },
  GetTaskRequest: { tenant: "string", id: "string", historyLength: "int32?" },
  CancelTaskRequest: { tenant: "string", id: "string", metadata: "Struct" },
  ListTasksRequest: {
    tenant: "string", contextId: "string", status: "TaskState", pageSize: "int32?", pageToken: "string", historyLength: "int32?",
    statusTimestampAfter: "Timestamp", includeArtifacts: "bool?",
  },
  GetExtendedAgentCardRequest: { tenant: "string" },
  SubscribeToTaskRequest: { tenant: "string", id: "string" },
  SendMessageResponse: { task: "Task", message: "Message" },
  StreamResponse: { task: "Task", message: "Message", statusUpdate: "TaskStatusUpdateEvent", artifactUpdate: "TaskArtifactUpdateEvent" },
  ListTasksResponse: { tasks: "Task[]", nextPageToken: "string", pageSize: "int32", totalSize: "int32" },
  Message: {
    messageId: "string", contextId: "string", taskId: "string", role: "Role", parts: "Part[]", metadata: "Struct",
    extensions: "string[]", referenceTaskIds: "string[]",
  },
  Part: { text: "string?", raw: "bytes?", url: "string?", data: "Value", metadata: "Struct", filename: "string", mediaType: "string" },
  Task: { id: "string", contextId: "string", status: "TaskStatus", artifacts: "Artifact[]", history: "Message[]", metadata: "Struct" },
  TaskStatus: { state: "TaskState", message: "Message", timestamp: "Timestamp" },
  Artifact: { artifactId: "string", name: "string", description: "string", parts: "Part[]", metadata: "Struct", extensions: "string[]" },
  TaskStatusUpdateEvent: { taskId: "string", contextId: "string", status: "TaskStatus", metadata: "Struct" },
  TaskArtifactUpdateEvent: { taskId: "string", contextId: "string", artifact: "Artifact", append: "bool", lastChunk: "bool", metadata: "Struct" },
  AgentCard: {
    name: "string", description: "string", supportedInterfaces: "AgentInterface[]", provider: "AgentProvider", version: "string",
    documentationUrl: "string?", capabilities: "AgentCapabilities", securitySchemes: "SecurityScheme{}",
    securityRequirements: "SecurityRequirement[]", defaultInputModes: "string[]", defaultOutputModes: "string[]", skills: "AgentSkill[]",
    signatures: "AgentCardSignature[]", iconUrl: "string?",
  },
  AgentInterface: { url: "string", protocolBinding: "string", tenant: "string", protocolVersion: "string" },
  AgentProvider: { url: "string", organization: "string" },
  AgentCapabilities: { streaming: "bool?", pushNotifications: "bool?", extensions: "AgentExtension[]", extendedAgentCard: "bool?" },
  AgentExtension: { uri: "string", description: "string", required: "bool", params: "Struct" },
  AgentSkill: {
    id: "string", name: "string", description: "string", tags: "string[]", examples: "string[]", inputModes: "string[]", outputModes: "string[]",
    securityRequirements: "SecurityRequirement[]",
  },
  AgentCardSignature: { protected: "string", signature: "string", header: "Struct" },
  SecurityRequirement: { schemes: "StringList{}" },
  StringList: { list: "string[]" },
  SecurityScheme: {
    apiKeySecurityScheme: "APIKeySecurityScheme", httpAuthSecurityScheme: "HTTPAuthSecurityScheme", oauth2SecurityScheme: "OAuth2SecurityScheme",
    openIdConnectSecurityScheme: "OpenIdConnectSecurityScheme", mtlsSecurityScheme: "MutualTlsSecurityScheme",
  },
  APIKeySecurityScheme: { description: "string", location: "string", name: "string" },
  HTTPAuthSecurityScheme: { description: "string", scheme: "string", bearerFormat: "string" },
  OAuth2SecurityScheme: { description: "string", flows: "OAuthFlows", oauth2MetadataUrl: "string" },
  OpenIdConnectSecurityScheme: { description: "string", openIdConnectUrl: "string" },
  MutualTlsSecurityScheme: { description: "string" },
  OAuthFlows: {
    authorizationCode: "AuthorizationCodeOAuthFlow", clientCredentials: "ClientCredentialsOAuthFlow", implicit: "ImplicitOAuthFlow",
    password: "PasswordOAuthFlow", deviceCode: "DeviceCodeOAuthFlow",
  },
  AuthorizationCodeOAuthFlow: { authorizationUrl: "string", tokenUrl: "string", refreshUrl: "string", scopes: "string{}", pkceRequired: "bool" },
  ClientCredentialsOAuthFlow: { tokenUrl: "string", refreshUrl: "string", scopes: "string{}" },
  ImplicitOAuthFlow: { authorizationUrl: "string", refreshUrl: "string", scopes: "string{}" },
  PasswordOAuthFlow: { tokenUrl: "string", refreshUrl: "string", scopes: "string{}" },
  DeviceCodeOAuthFlow: { deviceAuthorizationUrl: "string", tokenUrl: "string", refreshUrl: "string", scopes: "string{}" },
};
/** Of these fields a message may have only one. */
const ALTERNATIVES: Readonly<Record<string, readonly string[]>> = {
  Part: ["text", "raw", "url", "data"],
  ...Object.fromEntries(["SendMessageResponse", "StreamResponse", "SecurityScheme", "OAuthFlows"].map((type) => [type, Object.keys(TYPES[type])])),
};
const ENUMS: Readonly<Record<string, readonly string[]>> = {
  Role: ["ROLE_UNSPECIFIED", "ROLE_USER", "ROLE_AGENT"],
  TaskState: [
    "TASK_STATE_UNSPECIFIED", "TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED",
    "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_REJECTED", "TASK_STATE_AUTH_REQUIRED",
  ],
};

const snakeCase = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const NAMES = new Map(Object.entries(TYPES).map(([type, fields]) => [type, new Map(Object.keys(fields).flatMap((name) => [[name, name], [snakeCase(name), name]]))]));

/** A date in UTC with no more of its fraction than it needs, in groups of three digits. */
function timestamp(value: Json): string {
  const [, seconds, fraction = "", zone] = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{0,9}))?(Z|[+-]\d\d:\d\d)$/.exec(String(value)) ?? [];
  const local = Date.parse(`${seconds}Z`);
  // `Date` would move a day that does not exist, such as February 30, to another one.
  need(typeof value === "string" && !Number.isNaN(local) && new Date(local).toISOString().startsWith(seconds));
  const [hours, minutes] = zone === "Z" ? [0, 0] : zone.slice(1).split(":").map(Number);
  const moment = local - (zone.startsWith("-") ? -1 : 1) * (hours * 60 + minutes) * 60_000;
  const shown = new Date(moment).toISOString();
  need(/^(?!0000)\d{4}-/.test(shown));
  const digits = fraction.padEnd(9, "0").replace(/(?:000)+$/, "");
  return `${shown.slice(0, 19)}${digits === "" ? "" : `.${digits}`}Z`;
}

/** Every value counts as a message of its own, and an object or list in it as another. */
function anyValue(value: Json, depth: number): Json {
  need(depth <= MAX_DEPTH);
  if (Array.isArray(value)) {
    need(depth + 1 <= MAX_DEPTH);
    return value.map((item) => anyValue(item, depth + 2));
  }
  return isObject(value) ? struct(value, depth + 1) : value;
}

function struct(value: Json, depth: number): Json {
  need(isObject(value) && depth <= MAX_DEPTH);
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, anyValue(item, depth + 1)]));
}

function field(type: string, value: Json, depth: number): Json {
  if (type.endsWith("[]")) {
    need(Array.isArray(value));
    return value.map((item) => field(type.slice(0, -2), item, depth));
  }
  if (type.endsWith("{}")) {
    need(isObject(value));
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, field(type.slice(0, -2), item, depth)]));
  }
  switch (type) {
    case "string": need(typeof value === "string"); return value;
    case "bool": need(typeof value === "boolean"); return value;
    case "int32": need(Number.isInteger(value) && (value as number) >= -MAX_INT32 && (value as number) < MAX_INT32); return value;
    case "bytes": {
      const [, data] = /^([\w+/-]*)={0,2}$/.exec(typeof value === "string" ? value : "=") ?? [];
      need(typeof value === "string" && data !== undefined && data.length % 4 !== 1);
      return Buffer.from(data, "base64").toString("base64");
    }
    case "Timestamp": return timestamp(value);
    case "Struct": return struct(value, depth + 1);
    case "Value": return anyValue(value, depth + 1);
  }
  const names = ENUMS[type];
  if (names === undefined) return normalized(type, value, depth + 1);
  // An unknown number stays one, and the first name means that there is no value.
  const number = typeof value === "string" ? names.indexOf(value) : field("int32", value, depth) as number;
  need(typeof value !== "string" || number !== -1);
  return number === 0 ? 0 : names[number] ?? number;
}

/** Of a plain field, a list or a map. */
const isDefault = (value: Json) => value === "" || value === 0 || value === false || (typeof value === "object" && value !== null && Object.keys(value).length === 0);

/** The message as the SDK writes it, or `InvalidMessage`. */
export function normalized(type: string, value: Json, depth = 1): JsonObject {
  need(isObject(value) && depth <= MAX_DEPTH);
  const result: JsonObject = {};
  const seen = new Set<string>();
  for (const [given, item] of Object.entries(value)) {
    const name = NAMES.get(type)!.get(given);
    need(name !== undefined && !seen.has(name));
    seen.add(name);
    const declared = TYPES[type][name];
    // `null` is the same as no value, except for a part whose data is `null`.
    if (item === null && declared !== "Value") continue;
    const kind = declared.replace("?", "");
    const known = field(kind, item, depth);
    // A message counts as a value even if it is empty. A list, a map or a plain field does not.
    if (kind in TYPES || kind === "Struct" || declared === "Value" || declared.endsWith("?") || !isDefault(known)) result[name] = known;
  }
  need((ALTERNATIVES[type] ?? []).filter((name) => name in result).length <= 1);
  return result;
}

export function identifier(value: Json | undefined): void {
  need(typeof value === "string" && value !== "" && [...value].length <= 1024 && !/[\0-\x1f]/.test(value), "invalid_identity");
}

/** Core's own checks look at the message as it arrived, so they know only the names in camel case. */
function list(value: Json | undefined, least: number, most: number): Json[] {
  need(Array.isArray(value) && value.length >= least && value.length <= most, "invalid_parts");
  return value;
}

function checkParts(value: Json | undefined): void {
  for (const part of list(value, 1, MAX_PARTS)) {
    need(isObject(part) && ALTERNATIVES.Part.filter((name) => name in part).length === 1, "invalid_parts");
    if ("url" in part) identifier(part.url);
    for (const name of ["text", "raw"]) need(!(name in part) || typeof part[name] === "string", "invalid_parts");
  }
}

export function checkMessage(value: Json | undefined): void {
  need(isObject(value));
  identifier(value.messageId);
  need(value.role === "ROLE_USER" || value.role === "ROLE_AGENT", "invalid_role");
  checkParts(value.parts);
  for (const name of ["contextId", "taskId"]) if (name in value) identifier(value[name]);
  normalized("Message", value);
}

function checkStatus(value: Json | undefined): void {
  need(isObject(value) && ENUMS.TaskState.indexOf(value.state as string) > 0);
  if ("message" in value) checkMessage(value.message);
}

function checkArtifact(value: Json | undefined): void {
  need(isObject(value));
  identifier(value.artifactId);
  checkParts(value.parts);
}

function checkTask(value: Json | undefined): void {
  need(isObject(value));
  identifier(value.id);
  identifier(value.contextId);
  checkStatus(value.status);
  list(value.history ?? ("history" in value ? null : []), 0, 1000).forEach(checkMessage);
  list(value.artifacts ?? ("artifacts" in value ? null : []), 0, 256).forEach(checkArtifact);
}

function checkEvent(value: Json | undefined): void {
  need(isObject(value));
  identifier(value.taskId);
  identifier(value.contextId);
}

/** An agent card in the SDK's form, or `InvalidMessage`. */
export function agentCard(value: Json): JsonObject {
  need(isObject(value));
  for (const name of ["name", "description", "version"]) identifier(value[name]);
  for (const item of list(value.supportedInterfaces, 1, 32)) {
    need(isObject(item));
    for (const name of ["url", "protocolBinding", "protocolVersion"]) identifier(item[name]);
  }
  for (const name of ["defaultInputModes", "defaultOutputModes"]) need(list(value[name], 1, 32).every((mode) => typeof mode === "string" && mode !== ""));
  const skills = list(value.skills, 1, 256);
  for (const skill of skills) {
    need(isObject(skill));
    for (const name of ["id", "name", "description"]) identifier(skill[name]);
  }
  need(new Set(skills.map((skill) => (skill as JsonObject).id)).size === skills.length);
  return normalized("AgentCard", value);
}

const CHECKS: Readonly<Record<string, (value: Json | undefined) => void>> = {
  task: checkTask, message: checkMessage,
  statusUpdate: (value) => { checkEvent(value); checkStatus((value as JsonObject).status); },
  artifactUpdate: (value) => { checkEvent(value); checkArtifact((value as JsonObject).artifact); },
};

/** A result with one of the fields of `type`, such as a task or a message. */
export function oneResult(type: "SendMessageResponse" | "StreamResponse", value: Json): JsonObject {
  need(isObject(value));
  const given = ALTERNATIVES[type].filter((name) => name in value);
  need(given.length === 1);
  CHECKS[given[0]](value[given[0]]);
  return normalized(type, value);
}

export function task(value: Json): JsonObject {
  checkTask(value);
  return normalized("Task", value);
}

export function taskList(value: Json): JsonObject {
  need(isObject(value));
  list(value.tasks ?? ("tasks" in value ? null : []), 0, 1000).forEach(checkTask);
  return normalized("ListTasksResponse", value);
}
