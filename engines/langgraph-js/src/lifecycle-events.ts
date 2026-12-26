import { createHash, randomUUID } from "node:crypto";

/** The common lifecycle events of core that this package reports. */
export type LifecycleEventType =
  | "WorkflowStarted" | "WorkflowWaiting" | "WorkflowResumed" | "WorkflowCompleted" | "WorkflowFaulted" | "WorkflowCancelled"
  | "TaskStarted" | "TaskWaiting" | "TaskCompleted" | "TaskFaulted" | "TaskRetried" | "TaskCancelled";

/** The names are core's. A field that does not apply is absent. */
export type LifecycleData = Readonly<{
  event_id: string;
  event_type: LifecycleEventType;
  invocation_id: string;
  session_id: string;
  workflow_name: string;
  workflow_version: string;
  engine: string;
  parent_invocation_id?: string;
  parent_task_reference?: string;
  task_name?: string;
  task_reference?: string;
  /** The type of the event that a listener took. */
  event_name?: string;
  status: "running" | "waiting" | "completed" | "faulted" | "cancelled" | "retrying";
  /** Seconds since the task or workflow started in this process. */
  duration?: number;
  /** Which retry follows. */
  attempt?: number;
  reason?: string;
  /** Only the code: messages can hold data of the workflow. */
  error?: Readonly<{ code: string }>;
}>;

/** A CloudEvent in the form that core publishes. */
export type LifecycleEvent = Readonly<{
  specversion: "1.0"; id: string; source: string; type: string; subject: string; time: string; datacontenttype: string; dataschema: string; data: LifecycleData;
}>;

const STATUS: Readonly<Record<LifecycleEventType, LifecycleData["status"]>> = {
  WorkflowStarted: "running", WorkflowWaiting: "waiting", WorkflowResumed: "running", WorkflowCompleted: "completed", WorkflowFaulted: "faulted", WorkflowCancelled: "cancelled",
  TaskStarted: "running", TaskWaiting: "waiting", TaskCompleted: "completed", TaskFaulted: "faulted", TaskRetried: "retrying", TaskCancelled: "cancelled",
};

/** What the events of one invocation have in common. */
export type Origin = Pick<LifecycleData, "invocation_id" | "session_id" | "workflow_name" | "workflow_version" | "engine" | "parent_invocation_id" | "parent_task_reference">;
export type Detail = Pick<LifecycleData, "task_name" | "task_reference" | "event_name" | "duration" | "attempt" | "reason" | "error">;

export function lifecycleEvent(type: LifecycleEventType, origin: Origin, detail: Detail): LifecycleEvent {
  const id = randomUUID();
  return {
    specversion: "1.0", id, source: "urn:open-workflow-agent:lifecycle",
    type: `com.openworkflow.agent.lifecycle.${type.replace(/(?!^)[A-Z]/g, ".$&").toLowerCase()}.v1`,
    subject: origin.invocation_id, time: new Date().toISOString(), datacontenttype: "application/json", dataschema: "urn:open-workflow-agent:schema:lifecycle:1",
    data: { event_id: id, event_type: type, ...origin, ...detail, status: STATUS[type] },
  };
}

/**
 * Each event that Open Workflow 1.0.3 defines, with the name of its time. Nothing suspends a run here, so `suspended`
 * and `resumed` never happen: a run that waits is not suspended.
 */
const TIMES = {
  "workflow.started": "startedAt", "workflow.correlation-started": "startedAt", "workflow.correlation-completed": "completedAt",
  "workflow.cancelled": "cancelledAt", "workflow.faulted": "faultedAt", "workflow.completed": "completedAt",
  "task.created": "createdAt", "task.started": "startedAt", "task.retried": "retriedAt",
  "task.cancelled": "cancelledAt", "task.faulted": "faultedAt", "task.completed": "completedAt",
} as const;
export type SpecificationEventKind = keyof typeof TIMES;
export type SpecificationError = Readonly<{ type: string; status: number; instance?: string }>;

/** A CloudEvent with the data that the specification defines. The optional `output` and `correlationKeys` are left out. */
export type SpecificationEvent = Readonly<{
  specversion: "1.0"; id: string; source: string; type: `io.serverlessworkflow.${SpecificationEventKind}.v1`; subject: string; time: string; datacontenttype: string;
  data: Readonly<{
    /** The qualified name of the run, in the events of a workflow. */
    name?: string;
    definition?: Readonly<{ name: string; namespace: string; version: string }>;
    /** The qualified name of the run, and a JSON pointer, in the events of a task. */
    workflow?: string;
    task?: string;
    error?: SpecificationError;
    startedAt?: string; completedAt?: string; cancelledAt?: string; faultedAt?: string; createdAt?: string; retriedAt?: string;
  }>;
}>;

/** Which task, where in the run, and when it began. */
export type Occurrence = Readonly<{ reference?: string; place?: string; attempt?: number; time?: string; error?: SpecificationError }>;

const RUNTIME_ERROR = "https://serverlessworkflow.io/spec/1.0.0/errors/runtime";
const MAX_ERROR_TYPE_LENGTH = 2048;

/** The required fields and the place of an error, as `catch` sees them. */
export function specificationError({ type, status, instance }: Readonly<Record<string, unknown>>): SpecificationError {
  return {
    type: typeof type === "string" && type !== "" && [...type].length <= MAX_ERROR_TYPE_LENGTH ? type : RUNTIME_ERROR,
    status: Number.isSafeInteger(status) ? status as number : 500,
    ...(typeof instance === "string" ? { instance } : {}),
  };
}

export function specificationEvent(
  kind: SpecificationEventKind, id: string, definition: Readonly<{ name: string; namespace: string; version: string }>,
  { reference, place = "", attempt = 0, time = new Date().toISOString(), error }: Occurrence,
): SpecificationEvent {
  const name = `${definition.name}-${id}.${definition.namespace}`;
  return {
    // A run that goes on after a restart comes to the same task again. For a receiver that is the same event.
    specversion: "1.0", id: createHash("sha256").update(JSON.stringify([id, kind, place, attempt])).digest("hex"),
    source: "urn:open-workflow-agent:lifecycle", type: `io.serverlessworkflow.${kind}.v1`, subject: id, time, datacontenttype: "application/json",
    data: {
      ...(kind.startsWith("workflow.") ? { name } : { workflow: name, task: reference }),
      ...(kind === "workflow.started" ? { definition } : {}), [TIMES[kind]]: time, ...(error === undefined ? {} : { error }),
    },
  };
}
