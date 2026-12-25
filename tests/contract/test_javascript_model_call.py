"""The model and agent call fixtures the JavaScript component must match, on Python adapters."""

import asyncio
import copy
import json
import os
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-model-call.json").read_text(
        encoding="utf-8"
    )
)


class UnresolvedModel:
    """Accepts the prompt but never gives an answer the runtime can use."""

    def __init__(self, reason):
        self.reason = reason
        self.calls = []

    async def complete(self, prompt, *, options=None):
        self.calls.append(prompt)
        if self.reason == "timeout":
            await asyncio.Event().wait()
        if self.reason == "transport_failure":
            raise RuntimeError("private provider detail")
        return float("nan")


@pytest.mark.asyncio
@pytest.mark.parametrize("fixture", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_model_call_fixtures_match_python(tmp_path, fixture, name, engine_type):
    selected = copy.deepcopy(fixture["model"])
    if "unresolved" in selected:
        model = UnresolvedModel(selected["unresolved"])
        config = RuntimeConfig(model={"bounds": {"timeout_seconds": 0.5}})
    else:
        model = FakeModel(selected.get("responses"), failures=selected.get("failures", 0))
        config = RuntimeConfig(model={"bounds": {}} if selected.get("bounded") else {})
    if "instruction" in fixture:
        config.agent.instruction = fixture["instruction"]
    services = RuntimeServices(config, model=model, database_root=tmp_path)
    # The JavaScript component has no agent tools; core always offers its built-in ones.
    services.agent_tools = ()
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected model-call fixture SDK must be actual native execution"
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
                **fixture.get("workflow", {}),
            }
            if "tasks" in fixture
            else None  # The generated default workflow.
        )
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        result = await engine.invoke(plan, handle, fixture["input"])
        if "error" in fixture:
            assert result.status == "faulted" and result.error == fixture["error"]
        else:
            assert result.status == "completed", result.error
            assert result.output == fixture["output"]
        assert model.calls == fixture["prompts"]
    finally:
        await engine.shutdown()
        services.close()
