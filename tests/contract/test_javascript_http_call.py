"""HTTP, OpenAPI, MCP and A2A calls to a local server: cases the JavaScript component must match."""

import asyncio
import json
import os
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow
from scripted_http_server import http_case

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
CASES = [
    case
    for name in (
        "javascript-http-call",
        "javascript-openapi-call",
        "javascript-mcp-call",
        "javascript-a2a-call",
    )
    for case in json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_call_fixtures_match_python(tmp_path, case, name, engine_type):
    services = RuntimeServices(RuntimeConfig(), model=FakeModel(), database_root=tmp_path)
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected HTTP fixture SDK must be actual native execution"
    await engine.initialize(services)
    try:
        with http_case(case, services, tmp_path) as (fixture, requests):
            plan = compile_workflow(
                {
                    "document": {
                        "dsl": "1.0.3",
                        "namespace": "tests",
                        "name": "http-call",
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
                engine.invoke(plan, handle, fixture["input"]), timeout=20
            )
        if "error" in fixture:
            assert result.status == "faulted" and result.error == fixture["error"]
        else:
            assert result.status == "completed", result.error
            assert result.output == fixture["output"]
        operations = [request.pop("operation") for request in requests]
        assert [operations.index(item) for item in operations] == fixture["operations"]
        assert all(request.pop("sameOperation") for request in requests)
        assert requests == fixture["requests"]
    finally:
        await engine.shutdown()
        services.close()
