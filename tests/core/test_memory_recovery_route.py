"""The native memory recovery routes' own checks, with stub collaborators."""

from __future__ import annotations

from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from open_workflow_agent import memory_recovery_api
from open_workflow_agent.errors import (
    InvocationNotFound,
    InvocationStateError,
    UnsupportedWorkflowFeature,
)
from open_workflow_agent.memory_recovery_api import mount_memory_recovery

OPERATION = "1" * 64
DIGEST = "2" * 64
AUTHORIZATION = "3" * 64
KEY = {"Idempotency-Key": "k-1"}
SELECTED = SimpleNamespace(key="selected-key")
RECORDED = SimpleNamespace(request_digest="recorded-digest")


def mutation(key=OPERATION, binding="notes", version="1.0.0", collection="notes"):
    return SimpleNamespace(
        identity=SimpleNamespace(key=key),
        request_digest=DIGEST,
        parent=SimpleNamespace(task_reference="/do/0", occurrence=((0, 1),)),
        binding=SimpleNamespace(id=binding, version=version),
        collection=collection,
        key="k",
        kind="put",
    )


class Writes:
    def __init__(self, entries):
        self.entries = entries
        self.resolved = []

    def requests(self, handle):
        return list(self.entries)

    def _backend(self, target):
        return SimpleNamespace(storage_identity="storage")

    async def resolve(self, handle, target, decision):
        self.resolved.append((target, decision))
        return SimpleNamespace(request_digest="audit-digest")


class Journal:
    def __init__(self, parent=True, permission=None, audit=None):
        self.parent = parent
        self.permission = permission
        self.audit = audit

    def get(self, identity):
        if identity is SELECTED:
            return self.audit
        if identity == "decision":
            return self.permission
        return "parent-receipt" if self.parent else None


def build(
    monkeypatch,
    *,
    configured=True,
    guard=True,
    caller="alice",
    status="running",
    entries=None,
    journal=None,
    granted=True,
    parent_matches=True,
):
    entries = (
        [
            (mutation(), "pending"),
            (mutation(key="9" * 64), "resolved_complete"),
            (mutation(binding="other"), "pending"),
        ]
        if entries is None
        else entries
    )
    writes = Writes(entries)
    guarded = []
    authorized = []
    owned = []
    bindings = [SimpleNamespace(id="notes", version="1.0.0", collection="notes")]

    def authorize(handle, selected, action, resource, digest, *, execution_lease):
        authorized.append((selected, action, resource, execution_lease))
        return SimpleNamespace(receipt="granted") if granted else None

    services = SimpleNamespace(
        config=SimpleNamespace(memory=SimpleNamespace(native=bindings if configured else [])),
        native_memory_call_guard=(lambda operation: guarded.append(operation)) if guard else None,
        memory_writes=writes,
        effect_journal=journal or Journal(),
        invocations=SimpleNamespace(refresh=lambda handle: owned.append("refresh")),
        execution_authorizations=SimpleNamespace(
            verify_invocation=lambda handle: "original",
            authorize_request=lambda original, action, resource: authorized.append(
                (original, action, resource)
            ),
            authorize=authorize,
        ),
    )

    @asynccontextmanager
    async def own(handle):
        owned.append("own")
        yield

    engine = SimpleNamespace(_own_execution=own)
    handle = SimpleNamespace(
        invocation_id="inv-1", owner_principal="alice", status=status, _execution_lease="lease"
    )

    def verify(target, parent):
        if not parent_matches:
            raise ValueError("differs")

    monkeypatch.setattr(memory_recovery_api, "verify_mutation_parent", verify)
    monkeypatch.setattr(memory_recovery_api, "resolution_identity", lambda identity: SELECTED)
    monkeypatch.setattr(
        memory_recovery_api, "decision_identity", lambda selected, action, resource: "decision"
    )
    monkeypatch.setattr(
        memory_recovery_api,
        "ReceiptDependency",
        SimpleNamespace(_digest=lambda receipt: AUTHORIZATION),
    )
    monkeypatch.setattr(
        memory_recovery_api,
        "resolution_receipt",
        lambda target, storage, decision: RECORDED if decision.decision == "complete" else None,
    )
    monkeypatch.setattr(
        memory_recovery_api,
        "current_authority",
        lambda: SimpleNamespace(principal=SimpleNamespace(identity=caller)),
    )
    actions = []
    app = FastAPI()
    mount_memory_recovery(
        app,
        services,
        engine,
        lambda action, resource: actions.append((action, resource)),
        lambda invocation_id, request: handle,
    )
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    return SimpleNamespace(
        client=client,
        writes=writes,
        guarded=guarded,
        authorized=authorized,
        owned=owned,
        actions=actions,
    )


def body(**extra):
    return {"request_digest": DIGEST, "decision": "complete", **extra}


RESOLVE = f"/v1/invocations/inv-1/memory-writes/{OPERATION}/resolve"


@pytest.mark.asyncio
async def test_inspection_lists_only_installed_bindings_as_common_metadata(monkeypatch):
    harness = build(monkeypatch)
    async with harness.client:
        response = await harness.client.get("/v1/invocations/inv-1/memory-writes")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["profile"] == "owa/native-memory-recovery/v1"
    assert [(item["operation_id"], item["state"]) for item in payload["writes"]] == [
        (OPERATION, "pending"),
        ("9" * 64, "completed"),
    ]
    assert payload["writes"][0]["occurrence"] == [[0, 1]]
    assert harness.guarded == ["memory.put:1.0.0@notes"]
    assert harness.actions == [("memory.inspect", "invocation:inv-1")]
    # Inspection verifies the original authority but needs no resolve permission.
    assert harness.authorized == []


@pytest.mark.asyncio
async def test_a_live_resolution_is_authorized_under_the_execution_lease(monkeypatch):
    harness = build(monkeypatch)
    async with harness.client:
        response = await harness.client.post(RESOLVE, json=body(), headers=KEY)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "invocation_id": "inv-1",
        "operation_id": OPERATION,
        "decision": "complete",
        "resolution_digest": "audit-digest",
    }
    ((target, decision),) = harness.writes.resolved
    assert target.identity.key == OPERATION
    assert decision.authorization_digest == AUTHORIZATION
    assert harness.owned == ["own", "refresh"]
    assert harness.authorized == [
        ("original", "memory.resolve", "memory:self"),
        (SELECTED, "memory.resolve", "memory:self", "lease"),
    ]


@pytest.mark.asyncio
async def test_a_live_resolution_without_retained_authorization_is_refused(monkeypatch):
    harness = build(monkeypatch, granted=False)
    async with harness.client:
        with pytest.raises(InvocationStateError, match="retained authorization"):
            await harness.client.post(RESOLVE, json=body(), headers=KEY)
    assert harness.writes.resolved == []


@pytest.mark.asyncio
async def test_a_terminal_invocation_only_acknowledges_its_recorded_decision(monkeypatch):
    harness = build(
        monkeypatch, status="completed", journal=Journal(permission="permit", audit=RECORDED)
    )
    async with harness.client:
        response = await harness.client.post(RESOLVE, json=body(), headers=KEY)
    assert response.status_code == 200, response.text
    assert response.json()["resolution_digest"] == "recorded-digest"
    assert harness.writes.resolved == [] and harness.owned == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "journal,match",
    [
        (Journal(permission=None), "terminal invocations"),
        (Journal(permission="permit", audit=("other",)), "differs from the recorded decision"),
    ],
)
async def test_a_terminal_invocation_admits_no_new_or_different_decision(
    monkeypatch, journal, match
):
    harness = build(monkeypatch, status="completed", journal=journal)
    async with harness.client:
        with pytest.raises(InvocationStateError, match=match):
            await harness.client.post(RESOLVE, json=body(), headers=KEY)


@pytest.mark.asyncio
async def test_unknown_operations_and_changed_intents_are_refused(monkeypatch):
    harness = build(monkeypatch)
    async with harness.client:
        with pytest.raises(InvocationNotFound):
            await harness.client.post(
                f"/v1/invocations/inv-1/memory-writes/{'8' * 64}/resolve", json=body(), headers=KEY
            )
        with pytest.raises(InvocationStateError, match="differs from the retained intent"):
            await harness.client.post(RESOLVE, json=body(request_digest="7" * 64), headers=KEY)
    assert harness.writes.resolved == []


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["missing", "mismatch"])
async def test_a_write_without_its_catalog_request_is_refused(monkeypatch, case):
    harness = build(
        monkeypatch,
        journal=Journal(parent=case != "missing"),
        parent_matches=case != "mismatch",
    )
    async with harness.client:
        with pytest.raises(InvocationStateError, match="no matching catalog request"):
            await harness.client.post(RESOLVE, json=body(), headers=KEY)


@pytest.mark.asyncio
async def test_an_unacknowledged_abandonment_is_refused(monkeypatch):
    harness = build(monkeypatch)
    async with harness.client:
        with pytest.raises(InvocationStateError, match="explicit valid decision"):
            await harness.client.post(RESOLVE, json=body(decision="abandon_unknown"), headers=KEY)
    assert harness.writes.resolved == []


@pytest.mark.asyncio
async def test_other_principals_and_missing_guards_are_refused(monkeypatch):
    harness = build(monkeypatch, caller="bob")
    async with harness.client:
        with pytest.raises(InvocationNotFound):
            await harness.client.get("/v1/invocations/inv-1/memory-writes")
    assert harness.actions == []
    harness = build(monkeypatch, guard=False)
    async with harness.client:
        with pytest.raises(UnsupportedWorkflowFeature):
            await harness.client.get("/v1/invocations/inv-1/memory-writes")


@pytest.mark.asyncio
async def test_an_installation_without_native_memory_exposes_no_route(monkeypatch):
    harness = build(monkeypatch, configured=False)
    async with harness.client:
        response = await harness.client.get("/v1/invocations/inv-1/memory-writes")
    assert response.status_code == 404
