import { randomUUID } from "node:crypto";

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
