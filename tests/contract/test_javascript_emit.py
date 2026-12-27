"""Workflows that emit events: cases the JavaScript component must match, on Python.

``events`` holds what was published, in order. ``@id1`` is the first generated ID, ``@now`` a
generated time and ``@long1024`` a text of 1024 characters. Without ``output`` and ``error`` the
schema must reject the workflow; how it says so differs.
"""

import asyncio
import json
import os
import re
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import EventValidationError, OwaError
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-emit.json").read_text(
        encoding="utf-8"
    )
)
GENERATED_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
GENERATED_TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{6})?Z")


def masked(value, ids):
    if isinstance(value, dict):
        return {key: masked(item, ids) for key, item in value.items()}
    if isinstance(value, list):
        return [masked(item, ids) for item in value]
    if not isinstance(value, str):
        return value
    if GENERATED_ID.fullmatch(value):
        return f"@id{ids.setdefault(value, len(ids) + 1)}"
    if GENERATED_TIME.fullmatch(value) and not value.startswith("2026-01-"):
        return "@now"
    return f"@long{len(value)}" if len(value) > 1000 else value


async def run_case(fixture, tmp_path, name, engine_type):
    services = RuntimeServices(
        RuntimeConfig(model={"bounds": {}}), model=FakeModel(), database_root=tmp_path
    )
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected emit fixture SDK must be actual native execution"
    await engine.initialize(services)
    try:
        for workflow in fixture.get("workflows", []):
            services.workflow_catalog.register(workflow)
        try:
            plan = compile_workflow(
                {
                    "document": {
                        "dsl": "1.0.3",
                        "namespace": "tests",
                        "name": fixture["id"],
                        "version": "1.0.0",
                    },
                    "do": fixture["tasks"],
                    **fixture.get("workflow", {}),
                }
            )
        except OwaError as error:
            if error.code == "workflow_schema_error":
                return {"events": []}
            details = {"code": error.code, "message": error.message, "details": error.details}
            return {"error": details, "events": []}
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        refused = []
        for event in fixture.get("received", []):
            try:
                await services.event_bus.publish(
                    event, default_source="urn:open-workflow-agent:api"
                )
            except EventValidationError as error:
                refused.append(error.message)
        result = await asyncio.wait_for(engine.invoke(plan, handle, fixture["input"]), timeout=60)
        completed = result.status == "completed"
        rows = services.event_store.connection.execute(
            "SELECT envelope FROM event_outbox ORDER BY rowid"
        ).fetchall()
        outcome = {"output": result.output} if completed else {"error": result.error}
        if refused:
            outcome["refused"] = refused
        return masked({"events": [json.loads(row[0]) for row in rows], **outcome}, {})
    finally:
        await engine.shutdown()
        services.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("fixture", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_emit_fixtures_match_python(tmp_path, fixture, name, engine_type):
    expected = {key: fixture[key] for key in ("output", "error", "events") if key in fixture}
    assert await run_case(fixture, tmp_path, name, engine_type) == expected
