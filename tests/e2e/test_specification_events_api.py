"""The specification's lifecycle events through the event API."""

from __future__ import annotations

import json

import httpx
import pytest
from open_workflow_agent.api import create_app
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices

WORKFLOW = {
    "document": {"dsl": "1.0.3", "namespace": "shop", "name": "order", "version": "1.0.0"},
    "do": [{"a": {"set": {"private": "${ .private }"}}}],
}
SELECTED = {"observability": {"specification_events": True}}
URL = "/v1/events/lifecycle"


def _app(tmp_path, workflow, extra):
    config = RuntimeConfig.model_validate({"workflow": {"definition": workflow}, **extra})
    services = RuntimeServices(config, model=FakeModel(), database_root=tmp_path)
    return create_app(config=config, services=services), services


def _client(app):
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.mark.asyncio
async def test_second_form_leaves_the_common_events_as_they_are(tmp_path) -> None:
    app, services = _app(tmp_path, WORKFLOW, SELECTED)
    try:
        async with app.router.lifespan_context(app), _client(app) as client:
            response = await client.post("/v1/invoke", json={"input": {"private": "s3cret"}})
            assert response.status_code == 200, response.text
            run = response.json()["invocation_id"]
            common = (await client.get(URL)).json()
            assert common == (await client.get(URL, params={"form": "common"})).json()
            prefix = "com.openworkflow.agent.lifecycle."
            assert common and all(event["type"].startswith(prefix) for event in common)

            answer = await client.get(URL, params={"form": "specification"})
            assert answer.headers["content-type"].startswith("application/cloudevents-batch+json")
            events = answer.json()
            assert [event["type"] for event in events] == [
                f"io.serverlessworkflow.{kind}.v1"
                for kind in (
                    "workflow.started",
                    "task.created",
                    "task.started",
                    "task.completed",
                    "workflow.completed",
                )
            ]
            assert {event["subject"] for event in events} == {run}
            assert events[0]["data"]["name"] == f"order-{run}.shop"
            assert "s3cret" not in answer.text
            limited = await client.get(URL, params={"form": "specification", "limit": 2})
            assert limited.json() == events[-2:]

            query = {"form": "specification", "max_events": 2, "timeout_seconds": 1}
            replay = await client.get(
                f"{URL}/stream", params=query, headers={"Last-Event-ID": events[1]["id"]}
            )
            lines = [line for line in replay.text.splitlines() if line.startswith("data: {")]
            assert [json.loads(line[6:]) for line in lines[:2]] == events[2:4]
            # Each form has event IDs of its own.
            missing = await client.get(
                f"{URL}/stream", params=query, headers={"Last-Event-ID": common[0]["id"]}
            )
            assert missing.status_code == 409
            profile = (await client.get("/v1/capabilities")).json()["features"]
            assert profile["lifecycleStreaming"]["specificationEvents"]["replay"] == (
                "bounded_snapshot_by_last_event_id"
            )
            assert (await client.get(URL, params={"form": "other"})).status_code in {400, 422}
    finally:
        services.close()


@pytest.mark.asyncio
async def test_second_form_is_off_by_default(tmp_path) -> None:
    app, services = _app(tmp_path, WORKFLOW, {})
    try:
        async with app.router.lifespan_context(app), _client(app) as client:
            for path in (URL, f"{URL}/stream"):
                response = await client.get(path, params={"form": "specification"})
                assert response.status_code == 404
                assert response.json()["error"]["code"] == "specification_events_disabled"
            features = (await client.get("/v1/capabilities")).json()["features"]
            assert "specificationEvents" not in features["lifecycleStreaming"]
    finally:
        services.close()


@pytest.mark.asyncio
async def test_second_form_needs_the_same_permission(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("OWA_EVENTS_TOKEN", "events-controlled-token")
    extra = {
        **SELECTED,
        "server": {"api_security_profile": "reader"},
        "security": {
            "profiles": {
                "reader": {
                    "type": "bearer",
                    "token": {"from_env": "OWA_EVENTS_TOKEN"},
                    "principal": "events-reader",
                    "roles": ["reader"],
                }
            }
        },
        "execution_authorization": {"enabled": True, "id": "events", "policy": {"rules": []}},
    }
    app, services = _app(tmp_path, WORKFLOW, extra)
    known = {"Authorization": "Bearer events-controlled-token"}
    try:
        async with _client(app) as client:
            for path in (URL, f"{URL}/stream"):
                for headers, status in (({}, 401), (known, 403)):
                    response = await client.get(
                        path, params={"form": "specification"}, headers=headers
                    )
                    assert response.status_code == status
    finally:
        services.close()
