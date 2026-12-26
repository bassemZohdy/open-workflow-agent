"""A fork branch that fails, ends the workflow or wins a race stops its siblings.

The JavaScript component must match these cases on Python.
"""

import asyncio
import json
import os
from pathlib import Path

import pytest
from acting_model import ActingModel
from engine_cases import engine_cases
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-fork-failure.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.asyncio
@pytest.mark.parametrize("fixture", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_fork_failure_fixtures_match_python(tmp_path, fixture, name, engine_type):
    model = ActingModel()
    services = RuntimeServices(
        RuntimeConfig(model={"bounds": {}}), model=model, database_root=tmp_path
    )
    services.agent_tools = ("act",)
    services.invoke_agent_tool = model.invoke_tool
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected fork-failure fixture SDK must be actual native execution"
    await engine.initialize(services)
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
            }
        )
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        result = await asyncio.wait_for(engine.invoke(plan, handle, fixture["input"]), timeout=20)
        if "error" in fixture:
            assert result.status == "faulted" and result.error == fixture["error"]
        else:
            assert result.status == "completed", result.error
            assert result.output == fixture["output"]
        # Branches start together, so the order of their calls is not part of the contract.
        assert sorted(model.calls) == fixture["calls"]
        assert model.tool_calls == fixture.get("toolCalls", 0)
        assert model.cancelled == fixture["cancelled"]
    finally:
        await engine.shutdown()
        services.close()
