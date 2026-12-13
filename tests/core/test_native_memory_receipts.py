"""Completed native memory catalog results must match their retained common evidence."""

from __future__ import annotations

import json
import sqlite3
from types import SimpleNamespace

import pytest
from open_workflow_agent import native_memory_receipts
from open_workflow_agent.effects import EffectIdentity, effect_request_digest
from open_workflow_agent.native_memory_receipts import (
    verify_catalog_receipt,
    verify_mutation_parent,
)

FINGERPRINT = "f" * 64


def identity(operation, *, invocation="inv-1", task="/do/0"):
    return EffectIdentity(invocation, FINGERPRINT, task, (("/do/0", 1),), operation)


def binding(**changes):
    values = {
        "id": "notes",
        "version": "1.0.0",
        "collection": "notes",
        "max_record_bytes": 4096,
        "max_search_results": 4,
    }
    values.update(changes)
    return SimpleNamespace(**values)


def mutation(kind="put", parent=None, **changes):
    request = SimpleNamespace(
        kind=kind,
        key="k",
        value_json=json.dumps({"x": 1}) if kind == "put" else None,
        binding=SimpleNamespace(id="notes", version="1.0.0"),
        collection="notes",
        max_record_bytes=4096,
        semantic=None,
        parent=parent or identity(f"call:memory.{kind}:1.0.0@notes"),
        identity="child",
    )
    for key, value in changes.items():
        setattr(request, key, value)
    return request


def receipt(operation, payload, *, status="completed", output=None):
    return SimpleNamespace(
        status=status,
        request_digest=effect_request_digest(operation, payload),
        output={"ok": True} if output is None else output,
    )


@pytest.mark.parametrize(
    "kind,payload",
    [("put", {"key": "k", "value": {"x": 1}}), ("delete", {"key": "k"}), ("sweep", {})],
)
def test_mutation_parent_matches_its_enclosing_catalog_request(kind, payload):
    request = mutation(kind)
    verify_mutation_parent(request, receipt(f"memory.{kind}:1.0.0@notes", payload))


@pytest.mark.parametrize("case", ["payload", "operation"])
def test_mutation_parent_rejects_a_different_catalog_request(case):
    request = mutation("put")
    if case == "operation":
        request.parent = identity("call:memory.put:1.0.0@other")
    payload = {"key": "k", "value": {"x": 2 if case == "payload" else 1}}
    with pytest.raises(ValueError, match="enclosing catalog request"):
        verify_mutation_parent(request, receipt("memory.put:1.0.0@notes", payload))


class Writes:
    def __init__(self, requests):
        self._requests = requests

    def requests(self, handle):
        return [(item, "completed") for item in self._requests]


class Journal:
    def __init__(self, child=None, connection=None):
        self.child = child
        self.connection = connection

    def get(self, key):
        return self.child


def invocations(fingerprint=FINGERPRINT):
    handle = SimpleNamespace(workflow_fingerprint=fingerprint)
    return SimpleNamespace(get=lambda invocation_id: handle if fingerprint else None)


def verify(parent, result, *, writes=(), journal=None, store=None, bindings=None, profiles=None):
    verify_catalog_receipt(
        journal or Journal(),
        store or invocations(),
        Writes(list(writes)),
        [binding()] if bindings is None else bindings,
        parent,
        result,
        profiles,
    )


PUT = identity("call:memory.put:1.0.0@notes")
PUT_PAYLOAD = {"key": "k", "value": {"x": 1}}


@pytest.mark.parametrize(
    "parent,status",
    [
        (PUT, "failed"),
        (identity("call:memory.put:1.0.0@unknown"), "completed"),
        (identity("call:memory.get:1.1.0@notes"), "completed"),
    ],
)
def test_pending_unbound_or_other_versions_are_not_memory_proofs(parent, status):
    # Neither a missing invocation nor missing writes is consulted for these.
    verify(parent, receipt("x", {}, status=status), store=invocations(None))


def test_a_completed_call_needs_its_invocation():
    with pytest.raises(ValueError, match="invocation is unavailable"):
        verify(PUT, receipt("memory.put:1.0.0@notes", PUT_PAYLOAD), store=invocations(None))
    with pytest.raises(ValueError, match="invocation is unavailable"):
        verify(PUT, receipt("memory.put:1.0.0@notes", PUT_PAYLOAD), store=invocations("e" * 64))


def test_a_completed_mutation_matches_its_retained_completed_child():
    child = SimpleNamespace(status="completed")
    verify(
        PUT,
        receipt("memory.put:1.0.0@notes", PUT_PAYLOAD),
        writes=[mutation(parent=PUT)],
        journal=Journal(child),
    )


@pytest.mark.parametrize("count", [0, 2])
def test_a_completed_mutation_requires_exactly_one_retained_request(count):
    with pytest.raises(ValueError, match="one retained mutation"):
        verify(
            PUT,
            receipt("memory.put:1.0.0@notes", PUT_PAYLOAD),
            writes=[mutation(parent=PUT) for _ in range(count)],
        )


@pytest.mark.parametrize(
    "case",
    ["child_missing", "child_pending", "collection", "bytes", "semantic", "output"],
)
def test_a_completed_mutation_differing_from_its_proof_is_rejected(case):
    child = (
        None
        if case == "child_missing"
        else SimpleNamespace(status="pending" if case == "child_pending" else "completed")
    )
    request = mutation(parent=PUT)
    if case == "collection":
        request.collection = "other"
    elif case == "bytes":
        request.max_record_bytes = 1
    elif case == "semantic":
        request.semantic = "index"
    output = {"ok": False} if case == "output" else None
    with pytest.raises(ValueError, match="retained mutation proof"):
        verify(
            PUT,
            receipt("memory.put:1.0.0@notes", PUT_PAYLOAD, output=output),
            writes=[request],
            journal=Journal(child),
        )


OPEN: list[sqlite3.Connection] = []


@pytest.fixture(autouse=True)
def close_connections():
    yield
    while OPEN:
        OPEN.pop().close()


class Connection:
    is_postgresql = False

    def __init__(self, rows=(), table=True):
        self.database = sqlite3.connect(":memory:")
        OPEN.append(self.database)
        if table:
            self.database.execute(
                "CREATE TABLE memory_read_observations(invocation_id TEXT, request_json TEXT)"
            )
            self.database.executemany(
                "INSERT INTO memory_read_observations VALUES (?, ?)", list(rows)
            )

    def execute(self, statement, parameters=()):
        return self.database.execute(statement, parameters)


GET = identity("call:memory.get:1.0.0@notes")
SEARCH = identity("call:memory.search:1.0.0@notes")
SEMANTIC = identity("call:memory.search:1.1.0@notes")


def descriptor(parent, *, query=None, **changes):
    value = {
        "parent": {
            "invocation_id": parent.invocation_id,
            "workflow_fingerprint": parent.workflow_fingerprint,
            "task_reference": parent.task_reference,
            "occurrence": [list(item) for item in parent.occurrence],
            "operation": parent.operation,
        },
        "binding": {"id": "notes", "version": "1.0.0", "backend": "sqlite"},
        "namespace": "ns",
        "collection": "notes",
        "key": "k",
        "max_record_bytes": 4096,
    }
    if query is not None:
        value["query"] = query
    value.update(changes)
    return value


@pytest.fixture
def observed(monkeypatch):
    stored = {"value": json.dumps({"x": 1})}
    monkeypatch.setattr(native_memory_receipts, "_request", lambda *args: ("observed", None, None))
    monkeypatch.setattr(
        native_memory_receipts,
        "_load",
        lambda connection, store, child_identity, child: (None, stored["value"]),
    )

    class Query:
        @staticmethod
        def from_descriptor(value):
            return SimpleNamespace(**value)

    monkeypatch.setattr(native_memory_receipts, "MemorySearchQuery", Query)
    return stored


def read_journal(*descriptors, child=True, table=True):
    rows = [("inv-1", json.dumps(item)) for item in descriptors]
    return Journal(SimpleNamespace(status="completed") if child else None, Connection(rows, table))


def test_a_completed_get_matches_its_retained_observation(observed):
    verify(
        GET,
        receipt("memory.get:1.0.0@notes", {"key": "k"}, output={"value": {"x": 1}}),
        journal=read_journal(descriptor(GET), descriptor(SEARCH)),
    )


def test_a_completed_filtered_search_matches_its_retained_observation(observed):
    query = {"filter": {}, "limit": 4, "index": None, "text": None}
    verify(
        SEARCH,
        receipt("memory.search:1.0.0@notes", {"limit": 4}, output={"x": 1}),
        journal=read_journal(descriptor(SEARCH, query=query)),
    )


def test_a_completed_semantic_search_matches_its_installed_index(observed):
    query = {"filter": {"a": 1}, "limit": 2, "index": "idx", "text": "hello"}
    verify(
        SEMANTIC,
        receipt(
            "memory.search:1.1.0@notes",
            {"query": "hello", "filter": {"a": 1}, "limit": 2},
            output={"x": 1},
        ),
        journal=read_journal(descriptor(SEMANTIC, query=query)),
        profiles={"notes": "idx"},
    )


@pytest.mark.parametrize(
    "parent,query,profiles,match",
    [
        (
            SEARCH,
            {"filter": {}, "limit": 9, "index": None, "text": None},
            None,
            "installed binding",
        ),
        (SEARCH, {"filter": {}, "limit": 2, "index": "idx", "text": "t"}, None, "semantic query"),
        (
            SEMANTIC,
            {"filter": {}, "limit": 2, "index": "other", "text": "t"},
            {"notes": "idx"},
            "installed model",
        ),
    ],
)
def test_searches_must_match_their_installed_binding_and_index(
    observed, parent, query, profiles, match
):
    with pytest.raises(ValueError, match=match):
        verify(
            parent,
            receipt("x", {}, output={"x": 1}),
            journal=read_journal(descriptor(parent, query=query)),
            profiles=profiles,
        )


READ_MISMATCHES = {
    "no_table": (lambda: read_journal(table=False), "retained observation"),
    "none": (lambda: read_journal(), "one retained observation"),
    "two": (lambda: read_journal(descriptor(GET), descriptor(GET)), "one retained observation"),
    "no_child": (lambda: read_journal(descriptor(GET), child=False), "receipt is unavailable"),
    "collection": (
        lambda: read_journal(descriptor(GET, collection="other")),
        "retained observation",
    ),
    "bytes": (lambda: read_journal(descriptor(GET, max_record_bytes=1)), "retained observation"),
}


@pytest.mark.parametrize("case", sorted(READ_MISMATCHES))
def test_a_completed_read_differing_from_its_observation_is_rejected(observed, case):
    journal, match = READ_MISMATCHES[case]
    with pytest.raises(ValueError, match=match):
        verify(
            GET,
            receipt("memory.get:1.0.0@notes", {"key": "k"}, output={"value": {"x": 1}}),
            journal=journal(),
        )


def test_an_unbounded_observation_set_is_rejected(observed, monkeypatch):
    monkeypatch.setattr(native_memory_receipts, "MAX_READS", 1)
    with pytest.raises(ValueError, match="observation limit"):
        verify(
            GET,
            receipt("memory.get:1.0.0@notes", {"key": "k"}),
            journal=read_journal(descriptor(GET), descriptor(GET)),
        )


def test_an_oversized_observation_request_is_rejected(observed, monkeypatch):
    monkeypatch.setattr(native_memory_receipts, "MAX_REQUEST_BYTES", 8)
    with pytest.raises(ValueError, match="observation request is invalid"):
        verify(
            GET,
            receipt("memory.get:1.0.0@notes", {"key": "k"}),
            journal=read_journal(descriptor(GET)),
        )
