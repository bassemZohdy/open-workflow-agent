"""Configured MCP and A2A agent tools: cases the JavaScript component must match."""

import asyncio
import copy
import json
import os
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig, ToolConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.tools import ToolRegistry
from open_workflow_agent.workflow import compile_workflow
from scripted_http_server import http_case

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-protocol-tools.json").read_text(
        encoding="utf-8"
    )
)
WORKFLOW = {
    "document": {"dsl": "1.0.3", "namespace": "tests", "name": "tools", "version": "1.0.0"},
    "do": [{"a": {"call": "agent:1.0.0@default"}}],
}


def configured(tool):
    """The tool as a deployment of core declares it."""
    options = copy.deepcopy(tool["with"])
    endpoint = (
        options["transport"]["http"]["endpoint"] if tool["call"] == "mcp" else options.pop("server")
    )
    return ToolConfig(type=tool["call"], name=tool["name"], endpoint=endpoint, options=options)


async def allowed(*_):
    """The deployment allows every destination; its own tests cover the ones it does not."""


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_protocol_tool_cases_match_core(tmp_path, case, name, engine_type):
    model = FakeModel([*({"tool_calls": calls} for calls in case["requests"]), "done"])
    services = RuntimeServices(RuntimeConfig(), model=model, database_root=tmp_path)
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected protocol tool SDK must be actual native execution"
    await engine.initialize(services)
    try:
        with http_case(case, services, tmp_path) as (fixture, requests):
            services.protocols.authorize_destination = allowed
            services.protocols.authorize_credential = allowed
            services.tools = ToolRegistry.from_config(
                [configured(tool) for tool in fixture["tools"]], services.protocols
            )
            # A model cannot change where a tool leads, as in deployments with original authority.
            services.tools.authority_enabled = lambda: True
            services.agent_tools = services.tools.names()
            model.response = [
                *({"tool_calls": calls} for calls in copy.deepcopy(fixture["requests"])),
                "done",
            ]
            plan = compile_workflow(copy.deepcopy(WORKFLOW))
            handle = services.invocations.create(
                engine=name,
                session_id=None,
                user_id=None,
                workflow_name=plan.name,
                workflow_version=plan.version,
                workflow_fingerprint=plan.fingerprint,
            )
            result = await asyncio.wait_for(engine.invoke(plan, handle, {"input": "q"}), timeout=20)
        operations = [request.pop("operation") for request in requests]
        assert len(set(operations)) == len(operations)
        assert all(request.pop("sameOperation") for request in requests)
        seen = {
            "sent": requests,
            **(
                {"error": result.error}
                if result.status == "faulted"
                else {
                    "results": [
                        [item["result"] for item in prompt["tool_results"]]
                        for prompt in model.calls[1:]
                    ]
                }
            ),
        }
        assert model.calls[0]["tools"] == [tool["name"] for tool in case["tools"]]
        assert seen == {key: case[key] for key in ("sent", "error", "results") if key in case}
    finally:
        await engine.shutdown()
        services.close()
