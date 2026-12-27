"""The lifecycle events that Open Workflow 1.0.3 defines, as an optional second form.

They have a log of their own, so the common lifecycle events stay as they are. An event
names the workflow, its run and the task. It has no input, output or error message.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from .observability import CLOUD_EVENTS_SPECVERSION, CloudEvent, CloudEventLog
from .persistence import ExecutionHandle, InvocationStore
from .tracing import current_traceparent

RUNTIME_ERROR = "https://serverlessworkflow.io/spec/1.0.0/errors/runtime"
MAX_ERROR_TYPE_LENGTH = 2048
MAX_KNOWN_ORIGINS = 1024
# Each type with the name of its time. Neither engine can suspend a run, so
# `suspended` and `resumed` never happen: a run that waits is not suspended.
_TIMES = {
    "workflow.started": "startedAt",
    "workflow.correlation-started": "startedAt",
    "workflow.correlation-completed": "completedAt",
    "workflow.cancelled": "cancelledAt",
    "workflow.faulted": "faultedAt",
    "workflow.completed": "completedAt",
    "task.created": "createdAt",
    "task.started": "startedAt",
    "task.retried": "retriedAt",
    "task.cancelled": "cancelledAt",
    "task.faulted": "faultedAt",
    "task.completed": "completedAt",
}
SPECIFICATION_EVENT_TYPES = tuple(f"io.serverlessworkflow.{kind}.v1" for kind in _TIMES)


@dataclass(frozen=True, slots=True)
class Occurrence:
    """Which task, and which time that it runs."""

    reference: str | None = None
    path: tuple[tuple[str, int], ...] = ()
    attempt: int = 0


def specification_error(error: Mapping[str, Any]) -> dict[str, Any]:
    """The required fields and the place of an error, as `catch` sees them."""

    kind, status, instance = (error.get(name) for name in ("type", "status", "instance"))
    if not isinstance(kind, str) or not 0 < len(kind) <= MAX_ERROR_TYPE_LENGTH:
        kind = RUNTIME_ERROR
    if isinstance(status, float) and status.is_integer():
        status = int(status)
    if type(status) is not int or abs(status) >= 2**53:
        status = 500
    value: dict[str, Any] = {"type": kind, "status": status}
    if isinstance(instance, str):
        value["instance"] = instance
    return value


class SpecificationEvents(CloudEventLog):
    """Keep a bounded number of events in this process."""

    def __init__(self, invocations: InvocationStore) -> None:
        super().__init__()
        self.invocations = invocations
        self._origins: dict[str, tuple[str, str]] = {}
        invocations.prepare_origins()

    def _origin(
        self, handle: ExecutionHandle, namespace: str | None, now: str
    ) -> tuple[str, str] | None:
        known = self._origins.get(handle.invocation_id)
        if known is None:
            known = self.invocations.workflow_origin(handle, namespace, now)
            if known is not None:
                if len(self._origins) >= MAX_KNOWN_ORIGINS:
                    del self._origins[next(iter(self._origins))]
                self._origins[handle.invocation_id] = known
        return known

    def report(
        self,
        kind: str,
        handle: ExecutionHandle,
        *,
        namespace: str | None = None,
        occurrence: Occurrence | None = None,
        error: Mapping[str, Any] | None = None,
    ) -> None:
        now = datetime.now(UTC).isoformat().replace("+00:00", "Z")
        # Who cancels a waiting run has its handle, but not its definition.
        origin = self._origin(handle, namespace, now)
        if origin is None:
            return
        namespace, started = origin
        where = occurrence or Occurrence()
        time = started if kind == "workflow.started" else now
        name = f"{handle.workflow_name}-{handle.invocation_id}.{namespace}"
        data: dict[str, Any] = (
            {"name": name}
            if kind.startswith("workflow.")
            else {"workflow": name, "task": where.reference}
        )
        if kind == "workflow.started":
            data["definition"] = {
                "name": handle.workflow_name,
                "namespace": namespace,
                "version": handle.workflow_version,
            }
        data[_TIMES[kind]] = time
        if kind.endswith(".faulted"):
            data["error"] = specification_error(error or {})
        # A run that goes on after a wait or a restart comes to the same task again. For a
        # receiver that is the same event, because CloudEvents compares source and id.
        identity = json.dumps([handle.invocation_id, kind, where.path, where.attempt])
        self.publish(
            CloudEvent(
                specversion=CLOUD_EVENTS_SPECVERSION,
                id=hashlib.sha256(identity.encode()).hexdigest(),
                source="urn:open-workflow-agent:lifecycle",
                type=f"io.serverlessworkflow.{kind}.v1",
                subject=handle.invocation_id,
                time=time,
                datacontenttype="application/json",
                dataschema=None,
                data=data,
                traceparent=current_traceparent(),
            )
        )

    def publish(self, event: CloudEvent) -> None:
        if all(known.id != event.id for known in self.events):
            super().publish(event)
