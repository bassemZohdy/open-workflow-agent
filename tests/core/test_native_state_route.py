"""The native state routes' own checks, with stub collaborators and no native engine."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from open_workflow_agent import native_state_api
from open_workflow_agent.errors import InvocationNotFound, UnsupportedWorkflowFeature
from open_workflow_agent.native_state import CAPABILITY, NativeStateUnavailable
from open_workflow_agent.native_state_api import mount_native_state, native_state_capabilities

REFERENCE = "b" * 64


class Reader:
    def __init__(self, delay=0.0):
        self.verified = []
        self.reads = []
        self.delay = delay

    def verify(self, configuration):
        self.verified.append(configuration)

    async def read(self, handle, plan, query):
        self.reads.append((handle.invocation_id, plan, query))
        if self.delay:
            await asyncio.sleep(self.delay)
        return SimpleNamespace(as_dict=lambda: {"kind": query.kind, "plan": plan})


def build(
    monkeypatch,
    *,
    configured=True,
    capable=True,
    reader=None,
    caller="alice",
    timeout=1.0,
    changed=False,
):
    reader = Reader() if reader is None else reader
    configuration = (
        SimpleNamespace(timeout_seconds=timeout, max_page_size=50) if configured else None
    )
    authorized = []
    plans = []

    async def resolve_inspection(handle):
        plans.append(handle.invocation_id)
        return "plan"

    services = SimpleNamespace(
        config=SimpleNamespace(native_state=configuration),
        native_state_reader=reader if reader is not False else None,
        recovery_definitions=SimpleNamespace(resolve_inspection=resolve_inspection),
        execution_authorizations=SimpleNamespace(
            verify_invocation=lambda handle: "original",
            authorize_request=lambda original, action, resource: authorized.append(
                (original, action, resource)
            ),
        ),
    )
    engine = SimpleNamespace(
        capabilities=lambda: SimpleNamespace(native_extensions=(CAPABILITY,) if capable else ())
    )
    handles = [
        SimpleNamespace(invocation_id="inv-1", owner_principal="alice", workflow_fingerprint="a"),
        SimpleNamespace(
            invocation_id="inv-1",
            owner_principal="alice",
            workflow_fingerprint="z" if changed else "a",
        ),
    ]
    calls = []

    def invocation(invocation_id, request):
        calls.append(invocation_id)
        return handles[min(len(calls) - 1, 1)]

    actions = []
    monkeypatch.setattr(
        native_state_api,
        "current_authority",
        lambda: SimpleNamespace(principal=SimpleNamespace(identity=caller)),
    )
    app = FastAPI()
    mount_native_state(
        app,
        services,
        engine,
        lambda action, resource: actions.append((action, resource)),
        invocation,
    )
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    return client, reader, actions, authorized, plans


def test_capabilities_are_read_only():
    capabilities = native_state_capabilities()
    assert capabilities["profile"] == CAPABILITY
    assert capabilities["updates"] is False
    assert capabilities["action"] == "state.inspect"


@pytest.mark.asyncio
async def test_state_read_checks_the_owner_before_and_after_the_read(monkeypatch):
    client, reader, actions, authorized, plans = build(monkeypatch)
    async with client:
        response = await client.get("/v1/invocations/inv-1/state", params={"reference": REFERENCE})
    assert response.status_code == 200, response.text
    assert response.json() == {"kind": "state", "plan": "plan"}
    ((_, plan, query),) = reader.reads
    assert plan == "plan" and query.reference == REFERENCE
    assert actions == [("state.inspect", "invocation:inv-1")] * 2
    assert [item[1] for item in authorized] == ["state.inspect"] * 2
    assert len(reader.verified) == 2 and plans == ["inv-1"]


@pytest.mark.asyncio
async def test_history_uses_its_own_bounded_parameters(monkeypatch):
    client, reader, *_ = build(monkeypatch)
    async with client:
        response = await client.get(
            "/v1/invocations/inv-1/states", params={"before": REFERENCE, "limit": 5}
        )
    assert response.status_code == 200, response.text
    ((_, _, query),) = reader.reads
    assert (query.kind, query.before, query.limit) == ("history", REFERENCE, 5)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/v1/invocations/inv-1/state?debug=1",
        "/v1/invocations/inv-1/state?reference=" + REFERENCE + "&reference=" + REFERENCE,
        "/v1/invocations/inv-1/states?reference=" + REFERENCE,
    ],
)
async def test_unknown_or_repeated_query_parameters_are_refused(monkeypatch, path):
    client, reader, *_ = build(monkeypatch)
    async with client:
        with pytest.raises(UnsupportedWorkflowFeature):
            await client.get(path)
    assert reader.reads == []


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ["capability", "reader"])
async def test_unavailable_views_are_refused(monkeypatch, missing):
    client, reader, *_ = build(
        monkeypatch,
        capable=missing != "capability",
        reader=False if missing == "reader" else None,
    )
    async with client:
        with pytest.raises(UnsupportedWorkflowFeature):
            await client.get("/v1/invocations/inv-1/state")


@pytest.mark.asyncio
async def test_other_principals_never_reach_the_reader(monkeypatch):
    client, reader, actions, *_ = build(monkeypatch, caller="bob")
    async with client:
        with pytest.raises(InvocationNotFound):
            await client.get("/v1/invocations/inv-1/state")
    assert reader.reads == [] and actions == []


@pytest.mark.asyncio
async def test_a_definition_change_during_the_read_is_refused(monkeypatch):
    client, *_ = build(monkeypatch, changed=True)
    async with client:
        with pytest.raises(NativeStateUnavailable, match="definition changed"):
            await client.get("/v1/invocations/inv-1/state")


@pytest.mark.asyncio
async def test_a_slow_read_times_out(monkeypatch):
    client, *_ = build(monkeypatch, reader=Reader(delay=1), timeout=0.01)
    async with client:
        with pytest.raises(NativeStateUnavailable, match="timed out"):
            await client.get("/v1/invocations/inv-1/state")


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["state", "states"])
async def test_an_unconfigured_installation_exposes_no_route(monkeypatch, path):
    client, *_ = build(monkeypatch, configured=False)
    async with client:
        response = await client.get("/v1/invocations/inv-1/" + path)
    assert response.status_code == 404
