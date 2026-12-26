"""What the specification's lifecycle events hold, and how they are kept."""

from __future__ import annotations

import pytest
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.persistence import InvocationStore
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.specification_events import (
    MAX_KNOWN_ORIGINS,
    RUNTIME_ERROR,
    SPECIFICATION_EVENT_TYPES,
    Occurrence,
    SpecificationEvents,
    specification_error,
)
from open_workflow_agent.streaming import streaming_capabilities


def _handle(store: InvocationStore):
    return store.create(
        engine="test",
        session_id=None,
        user_id="person",
        workflow_name="order",
        workflow_version="1.0.0",
        workflow_fingerprint="f" * 64,
    )


def test_error_has_the_required_fields_and_no_text() -> None:
    error = {"type": "a", "status": 404, "instance": "/do/0/a", "title": "t", "detail": "d"}
    assert specification_error(error) == {"type": "a", "status": 404, "instance": "/do/0/a"}
    assert specification_error({}) == {"type": RUNTIME_ERROR, "status": 500}
    for kind in ("", 1, None, "x" * 2049):
        assert specification_error({"type": kind, "status": 404})["type"] == RUNTIME_ERROR
    assert specification_error({"type": "a", "status": 404.0})["status"] == 404
    for status in ("404", 404.5, True, None, 2**53, float("nan"), float("inf")):
        assert specification_error({"type": "a", "status": status})["status"] == 500


def test_repeated_change_is_the_same_event_also_after_a_restart(tmp_path) -> None:
    store = InvocationStore(tmp_path / "runs.db")
    events = SpecificationEvents(store)
    handle = _handle(store)
    path = (("/do/0/a", 1),)
    for _ in range(2):
        events.report("workflow.started", handle, namespace="shop")
        events.report(
            "task.started", handle, namespace="shop", occurrence=Occurrence("/do/0/a", path)
        )
    started, task = events.events
    name = f"order-{handle.invocation_id}.shop"
    assert started.data == {
        "name": name,
        "definition": {"name": "order", "namespace": "shop", "version": "1.0.0"},
        "startedAt": started.time,
    }
    assert task.data == {"workflow": name, "task": "/do/0/a", "startedAt": task.time}
    assert "dataschema" not in started.as_dict()
    others = [
        Occurrence("/do/0/a", (("/do/0/a", 2),)),
        Occurrence("/do/0/a", path, attempt=1),
    ]
    for occurrence in others:
        events.report("task.started", handle, namespace="shop", occurrence=occurrence)
    assert len({event.id for event in events.events}) == 4
    store.close()

    store = InvocationStore(tmp_path / "runs.db")
    again = SpecificationEvents(store)
    known = store.get(handle.invocation_id)
    assert known is not None
    again.report("workflow.started", known, namespace="shop")
    assert again.events == [started]
    # Who cancels the run knows only its handle.
    again.report("workflow.cancelled", known)
    cancelled = again.events[-1]
    assert cancelled.data == {"name": name, "cancelledAt": cancelled.time}
    # A run that began while the events were off has no known namespace.
    again.report("workflow.cancelled", _handle(store))
    assert len(again.events) == 2
    store.close()


def test_log_and_known_origins_are_bounded(monkeypatch) -> None:
    store = InvocationStore()
    events = SpecificationEvents(store)
    handles = [_handle(store) for _ in range(MAX_KNOWN_ORIGINS + 3)]
    for handle in handles:
        events.report("workflow.started", handle, namespace="shop")
    assert len(events._origins) == MAX_KNOWN_ORIGINS
    assert len(events.events) == events.max_events
    # An origin that is no longer in memory is read again.
    events.report("workflow.cancelled", handles[0])
    assert events.events[-1].data["name"].endswith(".shop")
    store.close()


@pytest.mark.parametrize("selected", [False, True])
def test_events_are_off_unless_selected(tmp_path, selected) -> None:
    observability = {"specification_events": True} if selected else {}
    config = RuntimeConfig.model_validate({"observability": observability})
    assert ("specification_events" in config.model_dump()["observability"]) is selected
    services = RuntimeServices(config, database_root=tmp_path)
    assert (services.specification_events is not None) is selected
    tables = services.invocations.connection.execute(
        "SELECT name FROM sqlite_master WHERE name = 'invocation_origins'"
    ).fetchall()
    assert bool(tables) is selected
    profile = streaming_capabilities(specification_events=selected)
    assert ("specificationEvents" in profile) is selected
    if selected:
        assert profile["specificationEvents"]["types"] == list(SPECIFICATION_EVENT_TYPES)
    services.close()
