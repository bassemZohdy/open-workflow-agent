"""The native stream route's own checks, with a real registry and no native engine."""

from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from open_workflow_agent import native_stream_api
from open_workflow_agent.config import NativeStreamsConfig
from open_workflow_agent.errors import InvocationNotFound, UnsupportedWorkflowFeature
from open_workflow_agent.native_extensions import LANGGRAPH_STREAMS, NativeExtensionRequirement
from open_workflow_agent.native_stream_api import (
    _stream,
    mount_native_streams,
    native_stream_capabilities,
)
from open_workflow_agent.native_stream_registry import NativeStreamRegistry
from open_workflow_agent.streaming import StreamLimits

REQUIREMENT = (NativeExtensionRequirement("langgraph.streams", "1.0.0"),)


def owner(services, principal="alice"):
    return services.invocations.create(
        engine="langgraph",
        session_id="s",
        user_id="u",
        owner_principal=principal,
        workflow_name="stream",
        workflow_version="1.0.0",
        workflow_fingerprint="a" * 64,
    )


def build(monkeypatch, services, *, configured=True, capable=True, registry=True, caller="alice"):
    configuration = NativeStreamsConfig(max_subscribers=1) if configured else None
    streams = NativeStreamRegistry(configuration or NativeStreamsConfig()) if registry else None
    handle = owner(services)
    actions = []
    authorized = []
    stub = SimpleNamespace(
        config=SimpleNamespace(observability=SimpleNamespace(native_streams=configuration)),
        native_streams=streams,
        execution_authorizations=SimpleNamespace(
            verify_invocation=lambda item: "original",
            authorize_request=lambda original, action, resource: authorized.append(
                (original, action, resource)
            ),
        ),
    )
    engine = SimpleNamespace(
        capabilities=lambda: SimpleNamespace(
            native_extensions=(LANGGRAPH_STREAMS,) if capable else ()
        )
    )
    monkeypatch.setattr(
        native_stream_api,
        "current_authority",
        lambda: SimpleNamespace(principal=SimpleNamespace(identity=caller)),
    )
    app = FastAPI()
    mount_native_streams(
        app,
        stub,
        engine,
        lambda action, resource: actions.append((action, resource)),
        lambda invocation_id, request: handle,
    )
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    return client, streams, handle, actions, authorized


def events(body: str) -> list[tuple[str, str]]:
    parsed = []
    for block in body.strip().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines() if ": " in line)
        parsed.append((fields["event"], fields["data"]))
    return parsed


def test_capabilities_describe_a_process_local_observation_profile():
    capabilities = native_stream_capabilities()
    assert capabilities["profile"] == LANGGRAPH_STREAMS
    assert capabilities["disconnectCancelsInvocation"] is False
    assert capabilities["action"] == "invocations.stream"


@pytest.mark.asyncio
async def test_owner_receives_retained_frames_then_the_completion_reason(monkeypatch, services):
    client, streams, handle, actions, authorized = build(monkeypatch, services)
    log = streams.begin(handle, REQUIREMENT)
    log.append("values", {"value": 1}, scope="/do")
    log.append("updates", {"value": 2}, scope="/do", task_reference="/do/0")
    streams.end(handle, "completed")
    async with client:
        response = await client.get(f"/v1/invocations/{handle.invocation_id}/stream")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    parsed = events(response.text)
    assert [name for name, _ in parsed] == [
        "native.observation",
        "native.observation",
        "stream.end",
    ]
    assert json.loads(parsed[-1][1]) == {"reason": "completed"}
    resource = "invocation:" + handle.invocation_id
    assert actions == [("invocations.stream", resource)]
    assert authorized == [("original", "invocations.stream", resource)]
    assert not streams._consumers
    streams.close()


@pytest.mark.asyncio
async def test_mode_filter_skips_other_modes(monkeypatch, services):
    client, streams, handle, *_ = build(monkeypatch, services)
    log = streams.begin(handle, REQUIREMENT)
    log.append("values", {"value": 1}, scope="/do")
    log.append("updates", {"value": 2}, scope="/do", task_reference="/do/0")
    streams.end(handle, "completed")
    async with client:
        response = await client.get(
            f"/v1/invocations/{handle.invocation_id}/stream", params={"mode": "updates"}
        )
    parsed = events(response.text)
    assert len(parsed) == 2
    assert json.loads(parsed[0][1])["mode"] == "updates"
    streams.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "params,reason",
    [({"max_events": 1}, "event_limit"), ({"max_bytes": 256}, "byte_limit")],
)
async def test_connection_limits_end_the_stream_with_their_reason(
    monkeypatch, services, params, reason
):
    client, streams, handle, *_ = build(monkeypatch, services)
    log = streams.begin(handle, REQUIREMENT)
    log.append("values", {"value": "x" * 200}, scope="/do")
    log.append("values", {"value": "y" * 200}, scope="/do")
    async with client:
        response = await client.get(
            f"/v1/invocations/{handle.invocation_id}/stream",
            params={**params, "timeout_seconds": 1},
        )
    parsed = events(response.text)
    if reason == "event_limit":
        assert [name for name, _ in parsed] == ["native.observation", "stream.end"]
        assert json.loads(parsed[-1][1]) == {"reason": reason}
    else:
        # A frame larger than the connection budget is never partially sent.
        assert all(name != "native.observation" for name, _ in parsed)
    streams.close()


@pytest.mark.asyncio
async def test_an_idle_stream_ends_at_its_deadline(monkeypatch, services):
    client, streams, handle, *_ = build(monkeypatch, services)
    streams.begin(handle, REQUIREMENT)
    async with client:
        response = await client.get(
            f"/v1/invocations/{handle.invocation_id}/stream", params={"timeout_seconds": 0.05}
        )
    assert events(response.text) == [("stream.end", '{"reason":"timeout"}')]
    assert not streams._consumers
    streams.close()


@pytest.mark.asyncio
async def test_failed_observation_logs_cannot_be_subscribed(monkeypatch, services):
    client, streams, handle, *_ = build(monkeypatch, services)
    log = streams.begin(handle, REQUIREMENT)
    log.fail("frame_limit")
    async with client:
        response = await client.get(f"/v1/invocations/{handle.invocation_id}/stream")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "native_stream_replay_unavailable"
    streams.close()


@pytest.mark.asyncio
async def test_missing_observations_and_unknown_replay_are_conflicts(monkeypatch, services):
    client, streams, handle, *_ = build(monkeypatch, services)
    async with client:
        response = await client.get(f"/v1/invocations/{handle.invocation_id}/stream")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "native_stream_replay_unavailable"
    streams.begin(handle, REQUIREMENT)
    async with httpx.AsyncClient(transport=client._transport, base_url="http://test") as again:
        response = await again.get(
            f"/v1/invocations/{handle.invocation_id}/stream",
            headers={"Last-Event-ID": "unknown"},
        )
    assert response.status_code == 409
    streams.close()


@pytest.mark.asyncio
async def test_subscriber_capacity_is_reported_without_streaming(monkeypatch, services):
    client, streams, handle, *_ = build(monkeypatch, services)
    streams.begin(handle, REQUIREMENT)
    _, held = streams.subscribe(handle)
    async with client:
        response = await client.get(f"/v1/invocations/{handle.invocation_id}/stream")
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "native_stream_capacity_exceeded"
    streams.release(held)
    streams.close()


@pytest.mark.asyncio
async def test_other_principals_never_reach_the_registry(monkeypatch, services):
    client, streams, handle, actions, _ = build(monkeypatch, services, caller="bob")
    async with client:
        with pytest.raises(InvocationNotFound):
            await client.get(f"/v1/invocations/{handle.invocation_id}/stream")
    assert actions == []
    streams.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ["capability", "registry"])
async def test_unavailable_profile_is_refused(monkeypatch, services, missing):
    client, streams, handle, *_ = build(
        monkeypatch,
        services,
        capable=missing != "capability",
        registry=missing != "registry",
    )
    async with client:
        with pytest.raises(UnsupportedWorkflowFeature):
            await client.get(f"/v1/invocations/{handle.invocation_id}/stream")
    if streams is not None:
        streams.close()


@pytest.mark.asyncio
async def test_an_unconfigured_installation_exposes_no_route(monkeypatch, services):
    client, _, handle, *_ = build(monkeypatch, services, configured=False, registry=False)
    async with client:
        response = await client.get(f"/v1/invocations/{handle.invocation_id}/stream")
    assert response.status_code == 404


async def collect(generator):
    return [item async for item in generator]


@pytest.mark.asyncio
async def test_a_log_failing_mid_stream_ends_as_observation_unavailable(services):
    streams = NativeStreamRegistry(NativeStreamsConfig())
    handle = owner(services)
    log = streams.begin(handle, REQUIREMENT)
    backlog, subscription = streams.subscribe(handle)
    log.fail("projection_failure")
    frames = await collect(_stream(backlog, subscription, StreamLimits(timeout_seconds=1), "all"))
    assert frames == [b'event: stream.end\ndata: {"reason":"observation_unavailable"}\n\n']
    streams.release(subscription)
    streams.close()


@pytest.mark.asyncio
async def test_an_expired_deadline_sends_only_the_terminal_event(services):
    streams = NativeStreamRegistry(NativeStreamsConfig())
    handle = owner(services)
    log = streams.begin(handle, REQUIREMENT)
    log.append("values", {"value": 1}, scope="/do")
    backlog, subscription = streams.subscribe(handle)
    limits = StreamLimits(timeout_seconds=1e-9)
    frames = await collect(_stream(backlog, subscription, limits, "all"))
    assert frames == [b'event: stream.end\ndata: {"reason":"timeout"}\n\n']
    streams.release(subscription)
    streams.close()
