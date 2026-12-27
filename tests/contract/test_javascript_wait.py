"""Workflows that wait: cases the JavaScript component must match, on Python.

Here a wait is durable: the engine stores it and continues later. The JavaScript component waits
within the run. The result has to be the same, and a run lasts ``at_least`` that many seconds.
Without ``output`` and ``error`` the schema must reject the workflow.
"""

import asyncio
import json
import os
import time
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import WorkflowSchemaError
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-wait.json").read_text(
        encoding="utf-8"
    )
)


async def run_case(fixture, tmp_path, name, engine_type):
    definition = {
        "document": {
            "dsl": "1.0.3",
            "namespace": "tests",
            "name": fixture["id"],
            "version": "1.0.0",
        },
        "do": fixture["tasks"],
        **fixture.get("workflow", {}),
    }
    try:
        plan = compile_workflow(definition)
    except WorkflowSchemaError:
        return {}
    services = RuntimeServices(RuntimeConfig(), model=FakeModel(), database_root=tmp_path)
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected wait fixture SDK must be actual native execution"
    await engine.initialize(services)
    try:
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        started = time.monotonic()
        async with asyncio.timeout(30):
            result = await engine.invoke(plan, handle, fixture["input"])
            while result.status not in {"completed", "faulted"}:
                await asyncio.sleep(0.01)
                result = services.invocations.get(handle.invocation_id)
        assert time.monotonic() - started >= fixture.get("at_least", 0)
        if result.status == "completed":
            return {"output": result.output}
        return {"error": result.error}
    finally:
        await engine.shutdown()
        services.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("fixture", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_wait_fixtures_match_python(tmp_path, fixture, name, engine_type):
    expected = {key: fixture[key] for key in ("output", "error") if key in fixture}
    assert await run_case(fixture, tmp_path, name, engine_type) == expected
