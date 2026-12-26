import { isDeepStrictEqual } from "node:util";

import { EventRejectedError, type EventOptions, type WorkflowEvent } from "../src/event-publication.js";

/** An event service that keeps its events and, like core's, refuses other content for a known event. */
export function recordingEvents(): { published: WorkflowEvent[]; events: NonNullable<EventOptions["events"]> } {
  const published: WorkflowEvent[] = [];
  const content = ({ time: _, ...rest }: WorkflowEvent) => rest;
  return {
    published,
    events: { async publish(event) {
      const known = published.find(({ id, source }) => id === event.id && source === event.source);
      if (known !== undefined && !isDeepStrictEqual(content(known), content(event))) {
        throw new EventRejectedError("event identity is already bound to different content");
      }
      published.push(event);
    } },
  };
}

const GENERATED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const GENERATED_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** Generated IDs, generated times and long texts as the shared fixture writes them. */
export function masked(value: unknown, ids: string[] = []): unknown {
  if (Array.isArray(value)) return value.map((item) => masked(item, ids));
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, masked(item, ids)]));
  if (typeof value !== "string") return value;
  if (GENERATED_ID.test(value)) {
    if (!ids.includes(value)) ids.push(value);
    return `@id${ids.indexOf(value) + 1}`;
  }
  if (GENERATED_TIME.test(value)) return "@now";
  return value.length > 1000 ? `@long${[...value].length}` : value;
}
