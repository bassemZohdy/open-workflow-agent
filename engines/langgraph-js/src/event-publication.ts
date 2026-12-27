import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { Json } from "./expressions.js";
import { type ActionOptions, dispatch, timeLimit } from "./model-call.js";

/** A CloudEvent without `specversion`, which belongs to how the host sends it. */
export type WorkflowEvent = Readonly<{
  id: string;
  source: string;
  type: string;
  time: string;
  subject?: string;
  datacontenttype?: string;
  dataschema?: string;
  data?: Json;
  /** Extension attributes, as the workflow gives them. */
  [extension: string]: Json | undefined;
}>;

/** `owner` is whose run publishes the event. `store.receive` takes it, so that the event only reaches their runs. */
export type PublicationOptions = ActionOptions & Readonly<{ owner: string }>;

export type EventOptions = Readonly<{
  events?: Readonly<{
    /**
     * Publishes one event of an `emit` task. The event is published once the promise resolves, and
     * only then does the workflow continue. `source` and `id` together identify an event: if both
     * are known with other content, throw an `EventRejectedError`.
     */
    publish(event: WorkflowEvent, options: PublicationOptions): Promise<void>;
  }>;
  eventTimeoutMs?: number;
}>;

/**
 * The event was not published, which a workflow may catch. The message becomes the public error
 * message, so it must not hold credentials or private details.
 */
export class EventRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventRejectedError";
  }
}

export type EventHost = Readonly<{
  publish: (event: WorkflowEvent, options: PublicationOptions) => Promise<void>;
  abort: (call: AbortController) => void;
  timeoutMs: number;
}>;

const MAX_EVENT_BYTES = 1_048_576;
const MAX_ID_LENGTH = 1024;
const TEXT_ATTRIBUTES = ["subject", "datacontenttype", "dataschema"] as const;

/** Call it in the host's own context, where its function then runs. */
export function admitEvents({ events, eventTimeoutMs }: EventOptions): EventHost | undefined {
  const timeoutMs = timeLimit(eventTimeoutMs, "eventTimeoutMs");
  if (events === undefined) return undefined;
  if (typeof events?.publish !== "function") throw new TypeError("events.publish must be a function");
  return {
    publish: AsyncLocalStorage.bind((event: WorkflowEvent, options: PublicationOptions) => events.publish(event, options)),
    abort: AsyncLocalStorage.bind((call: AbortController) => call.abort()),
    timeoutMs,
  };
}

/** What Python counts as false, which is when core fills in an ID or source. */
const isEmpty = (value: Json | undefined): boolean =>
  !value || (typeof value === "object" && Object.keys(value).length === 0);

/** The event that `properties` describe, such as `event.with`. */
export function eventOf(properties: Json, defaultSource: string): WorkflowEvent {
  const { id, source, type, time, data, ...rest } = properties as Record<string, Json>;
  const event: Record<string, Json> = {
    id: isEmpty(id) ? randomUUID() : id, source: isEmpty(source) ? defaultSource : source, type, time: time ?? new Date().toISOString(), ...rest,
    ...(data === undefined ? {} : { data }),
  };
  for (const name of TEXT_ATTRIBUTES) if (event[name] === null) delete event[name];
  const valid = ["id", "source", "type", "time", ...TEXT_ATTRIBUTES].every((name) => event[name] === undefined || typeof event[name] === "string")
    && type !== undefined && type !== "" && [...event.id as string].length <= MAX_ID_LENGTH
    && Buffer.byteLength(JSON.stringify(event), "utf8") <= MAX_EVENT_BYTES;
  if (!valid) throw new EventRejectedError("event envelope is invalid or exceeds configured bounds");
  return event as WorkflowEvent;
}

/** Hands the event to the host, together with `properties`, and waits until it is published. */
export async function publishEvent(host: EventHost, properties: Json, defaultSource: string, owner: string, run: AbortSignal | undefined): Promise<void> {
  const event = eventOf(properties, defaultSource);
  await dispatch(host.abort, run, "event publication", EventRejectedError, host.timeoutMs, (options) => host.publish(event, { ...options, owner }));
}
