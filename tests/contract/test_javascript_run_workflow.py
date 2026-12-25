"""Workflows that run other workflows: cases the JavaScript component must match, on Python.

``server`` holds the answers of an HTTP server; see ``scripted_http_server.http_case``.
``operations`` tells for each request which one was the first with the same operation key.
"""

import asyncio
import copy
import json
import os
import re
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow
from scripted_http_server import http_case

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-run-workflow.json").read_text(
        encoding="utf-8"
    )
)
INVOCATION = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


class ScriptedModel(FakeModel):
    """Records each prompt as it was sent; the agent keeps extending its message list."""

    async def complete(self, prompt, *, options=None):
        return await super().complete(copy.deepcopy(prompt), options=options)


class LostModel:
    """Takes each prompt, and then the connection breaks."""

    def __init__(self):
        self.calls = []

    async def complete(self, prompt, *, options=None):
        self.calls.append(prompt)
        raise RuntimeError("private provider detail")


async def run_case(fixture, tmp_path, name, engine_type):
    """The result, in which every ID is ``@invocation``, the model's prompts and the requests."""
    responses = fixture.get("responses", [])
    model = LostModel() if responses == "lost" else ScriptedModel(copy.deepcopy(responses))
    services = RuntimeServices(
        RuntimeConfig(model={"bounds": {}}), model=model, database_root=tmp_path
    )
    services.agent_tools = ()
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected child workflow fixture SDK must be actual native execution"
    await engine.initialize(services)
    try:
        with http_case(fixture, services, tmp_path) as (fixture, requests):
            for workflow in fixture["workflows"]:
                services.workflow_catalog.register(workflow)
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
            handle = services.invocations.create(
                engine=name,
                session_id=None,
                user_id=None,
                workflow_name=plan.name,
                workflow_version=plan.version,
                workflow_fingerprint=plan.fingerprint,
            )
            result = await asyncio.wait_for(
                engine.invoke(plan, handle, fixture["input"]), timeout=60
            )
            outcome = (
                {"output": result.output}
                if result.status == "completed"
                else {"error": result.error}
            )
            keys = [request["operation"] for request in requests]
            outcome = json.loads(INVOCATION.sub("@invocation", json.dumps(outcome)))
            return outcome, model.calls, [keys.index(key) for key in keys]
    finally:
        await engine.shutdown()
        services.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("fixture", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_child_workflow_fixtures_match_python(tmp_path, fixture, name, engine_type):
    outcome, prompts, operations = await run_case(fixture, tmp_path, name, engine_type)
    assert outcome == {key: fixture[key] for key in ("output", "error") if key in fixture}
    assert prompts == fixture.get("prompts", [])
    assert operations == fixture.get("operations", [])
