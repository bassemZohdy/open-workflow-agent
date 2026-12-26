"""The memory tool cases the JavaScript component must match, on core's bounded principal memory."""

import copy
import json
import time
from pathlib import Path

import pytest
from _selected_adapter_fixtures import ENGINES, runtime
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.execution_authority import authority_scope
from open_workflow_agent.workflow import compile_workflow
from test_execution_authority_isolation import actual_native, authority, create
from test_javascript_model_call import expand

CASES = expand(
    json.loads(
        (Path(__file__).resolve().parents[1] / "fixtures/javascript-agent-memory.json").read_text(
            encoding="utf-8"
        )
    )
)
NAMES = ("add_memory", "search_memory", "delete_memory")
WORKFLOW = {
    "document": {"dsl": "1.0.3", "namespace": "tests", "name": "memory", "version": "1.0.0"},
    "do": [{"a": {"call": "agent:1.0.0@default"}}],
}


def timeless(results):
    """Entries without the time at which they were stored, which must be about now."""
    values = [copy.deepcopy(item["result"]) for item in results]
    for entry in (entry for value in values if isinstance(value, list) for entry in value):
        assert abs(time.time() - entry.pop("created")) < 60
    return values


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", ENGINES)
async def test_same_memory_tool_cases_match_core(tmp_path, case, name, engine_type):
    services = runtime(tmp_path, "sqlite", bounded_memory=True)
    # Core also offers `search_knowledge`, which the JavaScript component does not have.
    services.agent_tools = NAMES
    engine = engine_type()
    actual_native(engine, name)
    await engine.initialize(services)

    async def ask(requests):
        model = FakeModel([*({"tool_calls": calls} for calls in copy.deepcopy(requests)), "done"])
        services.model.response, services.model.calls = model.response, model.calls
        plan = compile_workflow(copy.deepcopy(WORKFLOW))
        with authority_scope(authority(services, "alice")):
            return await engine.invoke(plan, create(services, name, plan), {"input": "q"})

    def results():
        assert services.model.calls[0]["tools"] == list(NAMES)
        return [timeless(prompt["tool_results"]) for prompt in services.model.calls[1:]]

    try:
        result = await ask(case["requests"])
        if "results" in case:
            assert (result.status, result.output) == ("completed", "done"), result.error
            assert results() == case["results"]
        else:
            assert result.status == "faulted"
            assert result.error == {
                "code": "workflow_execution_error",
                "message": "bounded memory admission failed",
                "details": {"stage": "memory", "reason": case["reason"], "instance": "/do/0/a"},
            }
            result = await ask([[{"name": "search_memory", "arguments": {}}]])
            assert result.status == "completed", result.error
            assert results() == [[case["left"]]]
    finally:
        await engine.shutdown()
        services.close()
