"""The state update routes' own checks, with stub collaborators and no native engine."""

from __future__ import annotations

import hashlib
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from open_workflow_agent import state_control_api
from open_workflow_agent.errors import (
    InvocationNotFound,
    InvocationStateError,
    UnsupportedWorkflowFeature,
)
from open_workflow_agent.native_state_policy import CAPABILITY
from open_workflow_agent.state_control_api import (
    UpdateStateRequest,
    mount_state_controls,
    state_control_capabilities,
)

REFERENCE = "c" * 64
OPERATION = "d" * 64
KEY = {"Idempotency-Key": "k-1"}


class Controller:
    def __init__(self):
        self.verified = []
        self.calls = []

    def verify(self, configuration):
        self.verified.append(configuration)

    async def update(self, handle, authority, **kwargs):
        self.calls.append(("update", kwargs))
        return {"state": "accepted"}

    async def inspect(self, handle, authority):
        self.calls.append(("inspect", {}))
        return {"operations": []}

    async def resolve(self, handle, authority, **kwargs):
        self.calls.append(("resolve", kwargs))
        return {"state": "resolved"}


def build(monkeypatch, *, configured=True, capable=True, controller=True, caller="alice"):
    selected = Controller() if controller else None
    authorized = []
    services = SimpleNamespace(
        config=SimpleNamespace(native_state_updates="configured" if configured else None),
        native_state_controller=selected,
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
    handle = SimpleNamespace(invocation_id="inv-1", owner_principal="alice")
    actions = []
    monkeypatch.setattr(
        state_control_api,
        "current_authority",
        lambda: SimpleNamespace(principal=SimpleNamespace(identity=caller)),
    )
    app = FastAPI()
    mount_state_controls(
        app,
        services,
        engine,
        lambda action, resource: actions.append((action, resource)),
        lambda invocation_id, request: handle,
    )
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    return client, selected, actions, authorized


def update_body(**extra):
    return {"base_reference": REFERENCE, "task_reference": "/do/0", "values": {"v": 1}, **extra}


def resolve_body(**extra):
    return {"request_digest": REFERENCE, "decision": "complete", **extra}


def test_capabilities_name_every_state_control_action():
    capabilities = state_control_capabilities()
    assert capabilities["profile"] == CAPABILITY
    assert capabilities["actions"] == ["state.update", "state.inspect", "state.resolve"]
    assert capabilities["replay"] is False


def test_update_values_must_be_finite_bounded_json():
    with pytest.raises(ValueError):
        UpdateStateRequest.model_validate(update_body(values={"v": "x" * 70_000}))


@pytest.mark.asyncio
async def test_update_derives_the_request_id_and_rechecks_authority(monkeypatch):
    client, controller, actions, authorized = build(monkeypatch)
    async with client:
        response = await client.post(
            "/v1/invocations/inv-1/state-updates", json=update_body(), headers=KEY
        )
    assert response.status_code == 200, response.text
    ((kind, call),) = controller.calls
    expected = hashlib.sha256(json.dumps([CAPABILITY, "inv-1", "k-1"]).encode()).hexdigest()
    assert kind == "update"
    assert call == {
        "request_id": expected,
        "base_reference": REFERENCE,
        "task_reference": "/do/0",
        "values": {"v": 1},
    }
    assert actions == [("state.update", "invocation:inv-1")] * 2
    assert [item[1] for item in authorized] == ["state.update"] * 2
    assert len(controller.verified) == 2


@pytest.mark.asyncio
async def test_inspect_uses_its_own_action(monkeypatch):
    client, controller, actions, _ = build(monkeypatch)
    async with client:
        response = await client.get("/v1/invocations/inv-1/state-updates")
    assert response.json() == {"operations": []}
    assert actions == [("state.inspect", "invocation:inv-1")] * 2


@pytest.mark.asyncio
async def test_resolve_carries_an_explicit_decision(monkeypatch):
    client, controller, actions, _ = build(monkeypatch)
    async with client:
        response = await client.post(
            f"/v1/invocations/inv-1/state-updates/{OPERATION}/resolve",
            json=resolve_body(),
            headers=KEY,
        )
    assert response.json() == {"state": "resolved"}, response.text
    ((kind, call),) = controller.calls
    assert kind == "resolve"
    assert call["operation_id"] == OPERATION and call["request_digest"] == REFERENCE
    assert call["decision"].decision == "complete"
    assert actions == [("state.resolve", "invocation:inv-1")] * 2


@pytest.mark.asyncio
async def test_resolve_refuses_an_unacknowledged_abandonment(monkeypatch):
    client, controller, *_ = build(monkeypatch)
    async with client:
        with pytest.raises(InvocationStateError):
            await client.post(
                f"/v1/invocations/inv-1/state-updates/{OPERATION}/resolve",
                json=resolve_body(decision="abandon_unknown"),
                headers=KEY,
            )
    assert controller.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "method,path,body",
    [
        ("POST", "/v1/invocations/inv-1/state-updates", update_body()),
        ("POST", f"/v1/invocations/inv-1/state-updates/{OPERATION}/resolve", resolve_body()),
    ],
)
async def test_repeated_idempotency_keys_are_refused(monkeypatch, method, path, body):
    client, controller, *_ = build(monkeypatch)
    async with client:
        with pytest.raises(UnsupportedWorkflowFeature):
            await client.request(
                method,
                path,
                json=body,
                headers=[("Idempotency-Key", "k-1"), ("Idempotency-Key", "k-2")],
            )
    assert controller.calls == []


@pytest.mark.asyncio
async def test_query_parameters_are_refused(monkeypatch):
    client, controller, *_ = build(monkeypatch)
    async with client:
        with pytest.raises(UnsupportedWorkflowFeature):
            await client.get("/v1/invocations/inv-1/state-updates?debug=1")
    assert controller.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ["capability", "controller"])
async def test_unavailable_controls_are_refused(monkeypatch, missing):
    client, *_ = build(
        monkeypatch, capable=missing != "capability", controller=missing != "controller"
    )
    async with client:
        with pytest.raises(UnsupportedWorkflowFeature):
            await client.get("/v1/invocations/inv-1/state-updates")


@pytest.mark.asyncio
async def test_other_principals_never_reach_the_controller(monkeypatch):
    client, controller, actions, _ = build(monkeypatch, caller="bob")
    async with client:
        with pytest.raises(InvocationNotFound):
            await client.get("/v1/invocations/inv-1/state-updates")
    assert controller.calls == [] and actions == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path,body,headers",
    [
        ("/v1/invocations/inv-1/state-updates", update_body(), {}),
        ("/v1/invocations/inv-1/state-updates", update_body(extra=True), KEY),
        ("/v1/invocations/inv-1/state-updates", update_body(base_reference="x"), KEY),
        ("/v1/invocations/inv-1/state-updates/short/resolve", resolve_body(), KEY),
        (f"/v1/invocations/inv-1/state-updates/{OPERATION}/resolve", resolve_body(), {}),
    ],
)
async def test_malformed_requests_are_rejected_before_any_authorization(
    monkeypatch, path, body, headers
):
    client, controller, actions, _ = build(monkeypatch)
    async with client:
        response = await client.post(path, json=body, headers=headers)
    assert response.status_code == 422
    assert controller.calls == [] and actions == []


@pytest.mark.asyncio
async def test_an_unconfigured_installation_exposes_no_route(monkeypatch):
    client, *_ = build(monkeypatch, configured=False)
    async with client:
        response = await client.get("/v1/invocations/inv-1/state-updates")
    assert response.status_code == 404
