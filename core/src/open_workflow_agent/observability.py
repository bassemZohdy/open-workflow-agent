"""Framework-neutral lifecycle events for workflow execution."""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Protocol
from uuid import uuid4

from .tracing import current_traceparent

if TYPE_CHECKING:
    from .lifecycle_history import LifecycleHistory

CLOUD_EVENTS_SPECVERSION = "1.0"
LIFECYCLE_CLOUD_EVENT_SCHEMA = "urn:open-workflow-agent:schema:lifecycle:1"
_SAFE_PROGRESS_FIELDS = frozenset({"phase", "completed", "total"})
_STREAM_OVERFLOW = object()


@dataclass(frozen=True, slots=True)
class WorkflowEvent:
    event_type: str
    invocation_id: str | None = None
    session_id: str | None = None
    workflow_name: str | None = None
    workflow_version: str | None = None
    task_name: str | None = None
    task_reference: str | None = None
    engine: str | None = None
    operation_id: str | None = None
    execution_id: str | None = None
    parent_invocation_id: str | None = None
    parent_task_reference: str | None = None
    event_id: str = field(default_factory=lambda: str(uuid4()))
    event_name: str | None = None
    duration: float | None = None
    status: str | None = None
    attempt: int | None = None
    progress: dict[str, Any] | None = None
    reason: str | None = None
    error: dict[str, Any] | None = None

    def as_dict(self) -> dict[str, Any]:
        return {key: value for key, value in asdict(self).items() if value is not None}

    def to_cloud_event(self) -> CloudEvent:
        """Convert one common lifecycle event to a safe CloudEvents payload."""

        event_id = self.event_id or str(uuid4())
        data: dict[str, Any] = {
            "event_id": event_id,
            "event_type": self.event_type,
        }
        for name in (
            "invocation_id",
            "session_id",
            "workflow_name",
            "workflow_version",
            "task_name",
            "task_reference",
            "engine",
            "operation_id",
            "execution_id",
            "parent_invocation_id",
            "parent_task_reference",
            "event_name",
            "duration",
            "status",
            "attempt",
            "reason",
        ):
            value = getattr(self, name)
            if value is not None:
                data[name] = value
        if isinstance(self.progress, dict):
            progress = {
                key: value
                for key, value in self.progress.items()
                if key in _SAFE_PROGRESS_FIELDS and isinstance(value, (bool, int, float, str))
            }
            if progress:
                data["progress"] = progress
        if isinstance(self.error, dict):
            code = self.error.get("code")
            if isinstance(code, str):
                data["error"] = {"code": code}
        return CloudEvent(
            specversion=CLOUD_EVENTS_SPECVERSION,
            id=event_id,
            source="urn:open-workflow-agent:lifecycle",
            type=f"com.openworkflow.agent.lifecycle.{_cloud_event_type(self.event_type)}.v1",
            subject=self.invocation_id or self.task_reference or self.workflow_name,
            time=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
            datacontenttype="application/json",
            dataschema=LIFECYCLE_CLOUD_EVENT_SCHEMA,
            data=data,
            traceparent=current_traceparent(),
        )


@dataclass(frozen=True, slots=True)
class CloudEvent:
    """CloudEvents 1.0 structured JSON representation."""

    specversion: str
    id: str
    source: str
    type: str
    subject: str | None
    time: str
    datacontenttype: str
    dataschema: str | None
    data: dict[str, Any]
    traceparent: str | None = None

    def as_dict(self) -> dict[str, Any]:
        value: dict[str, Any] = {
            "specversion": self.specversion,
            "id": self.id,
            "source": self.source,
            "type": self.type,
            "time": self.time,
            "datacontenttype": self.datacontenttype,
            "data": self.data,
        }
        if self.dataschema is not None:
            value["dataschema"] = self.dataschema
        if self.subject is not None:
            value["subject"] = self.subject
        if self.traceparent is not None:
            value["traceparent"] = self.traceparent
        return value

    def raw(self) -> str:
        return json.dumps(self.as_dict(), ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _cloud_event_type(event_type: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", ".", event_type).lower()


class EventSink(Protocol):
    def emit(self, event: WorkflowEvent) -> None: ...


class NullEventSink:
    def emit(self, event: WorkflowEvent) -> None:
        return None


class InMemoryEventSink:
    """Deterministic event sink used by tests and embedding applications."""

    def __init__(self) -> None:
        self.events: list[WorkflowEvent] = []

    def emit(self, event: WorkflowEvent) -> None:
        self.events.append(event)


class LifecycleSubscription:
    """One bounded live subscription owned by a lifecycle event sink."""

    def __init__(
        self,
        queue: asyncio.Queue[CloudEvent | object],
        close_callback: Any,
    ) -> None:
        self._queue = queue
        self._close_callback = close_callback
        self._closed = False

    async def receive(self, *, timeout: float) -> CloudEvent:
        item = await asyncio.wait_for(self._queue.get(), timeout=timeout)
        if item is _STREAM_OVERFLOW:
            raise BufferError("lifecycle stream subscriber exceeded its bounded queue")
        if not isinstance(item, CloudEvent):
            raise RuntimeError("invalid lifecycle stream item")
        return item

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self._close_callback()


class CloudEventLog:
    """Retain a bounded CloudEvents snapshot and pass new events to subscribers."""

    def __init__(
        self,
        *,
        max_events: int = 1000,
        max_subscribers: int = 32,
        history: LifecycleHistory | None = None,
    ) -> None:
        self.max_events = max_events
        self.max_subscribers = max_subscribers
        self.events: list[CloudEvent] = []
        self._subscribers: dict[int, asyncio.Queue[CloudEvent | object]] = {}
        self._next_subscriber_id = 1
        self.history = history
        self._history_subscribers: set[int] = set()

    def publish(self, cloud_event: CloudEvent) -> None:
        self.events.append(cloud_event)
        if len(self.events) > self.max_events:
            del self.events[: len(self.events) - self.max_events]
        for subscriber_id, queue in tuple(self._subscribers.items()):
            try:
                queue.put_nowait(cloud_event)
            except asyncio.QueueFull:
                self._subscribers.pop(subscriber_id, None)
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                try:
                    queue.put_nowait(_STREAM_OVERFLOW)
                except asyncio.QueueFull:
                    pass

    def snapshot(self, limit: int = 100) -> list[CloudEvent]:
        if self.history is not None:
            return self.history.snapshot(min(limit, self.history.config.max_events))
        return list(self.events[-limit:])

    def subscribe(
        self,
        *,
        last_event_id: str | None = None,
        queue_size: int = 64,
    ) -> tuple[list[CloudEvent], LifecycleSubscription]:
        """Atomically capture bounded replay state and register for live events."""

        if queue_size < 1:
            raise ValueError("lifecycle stream queue_size must be greater than zero")
        if len(self._subscribers) + len(self._history_subscribers) >= self.max_subscribers:
            raise RuntimeError("maximum lifecycle stream subscribers reached")

        if self.history is not None:
            from .lifecycle_history import HistorySubscription

            replay_events, cursor = self.history.replay(last_event_id)
            subscriber_id = self._next_subscriber_id
            self._next_subscriber_id += 1
            self._history_subscribers.add(subscriber_id)
            return replay_events, HistorySubscription(
                self.history,
                cursor,
                queue_size,
                lambda: self._history_subscribers.discard(subscriber_id),
            )

        backlog: list[CloudEvent]
        if last_event_id is None:
            backlog = []
        else:
            index = next(
                (index for index, event in enumerate(self.events) if event.id == last_event_id),
                None,
            )
            if index is None:
                raise LookupError("last lifecycle event id is outside the bounded replay window")
            backlog = list(self.events[index + 1 :])

        subscriber_id = self._next_subscriber_id
        self._next_subscriber_id += 1
        queue: asyncio.Queue[CloudEvent | object] = asyncio.Queue(maxsize=queue_size)
        self._subscribers[subscriber_id] = queue

        def close() -> None:
            self._subscribers.pop(subscriber_id, None)

        return backlog, LifecycleSubscription(queue, close)


class LifecycleCloudEventSink(CloudEventLog):
    """Forward common events and retain a bounded CloudEvents snapshot."""

    def __init__(
        self,
        downstream: EventSink,
        *,
        max_events: int = 1000,
        max_subscribers: int = 32,
        history: LifecycleHistory | None = None,
    ) -> None:
        super().__init__(max_events=max_events, max_subscribers=max_subscribers, history=history)
        self.downstream = downstream

    def emit(self, event: WorkflowEvent) -> None:
        if (
            event.event_type == "SandboxExecutionFailed"
            and isinstance(event.error, dict)
            and event.error.get("code") == "invocation_cancelled"
        ):
            event = replace(
                event,
                event_type="SandboxExecutionCancelled",
                status="cancelled",
                reason="cancelled",
            )
        cloud_event = event.to_cloud_event()
        if self.history is not None:
            self.history.append(cloud_event)
        self.downstream.emit(event)
        self.publish(cloud_event)
