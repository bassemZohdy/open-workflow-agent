"""LangGraph Python reports the native events that the JavaScript component must report too."""

import asyncio
import json
from collections import defaultdict
from pathlib import Path

import pytest
from acting_model import ActingModel
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import ProviderBoundsConfig
from open_workflow_agent.errors import OwaError, ToolError
from open_workflow_agent.execution_authority import authority_scope
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

pytest.importorskip("langgraph.graph")
from native_stream_test_support import authority, configuration
from open_workflow_agent_langgraph import LangGraphWorkflowEngine


def expand(value):
    """The fixture writes long repeated text as ``{"$repeat": "ab", "$times": 2048}``."""
    if isinstance(value, dict):
        if set(value) == {"$repeat", "$times"}:
            return value["$repeat"] * value["$times"]
        return {key: expand(item) for key, item in value.items()}
    return [expand(item) for item in value] if isinstance(value, list) else value


FIXTURE = expand(
    json.loads(
        (Path(__file__).resolve().parents[1] / "fixtures/javascript-native-streams.json").read_text(
            encoding="utf-8"
        )
    )
)


def source(case, owa):
    return {
        "document": {
            "dsl": "1.0.3",
            "namespace": "tests",
            "name": case["id"],
            "version": "1.0.0",
            "metadata": {"owa": owa},
        },
        "do": case.get("tasks", [{"a": {"set": {"x": 1}}}]),
        **case.get("workflow", {}),
    }


class SelectedModel:
    """Passes each prompt to the model of the current case, inside the configured bounds."""

    def __init__(self):
        self.selected = FakeModel()

    async def complete(self, prompt, *, options=None):
        return await self.selected.complete(prompt, options=options)


@pytest.fixture
async def runtime(tmp_path, monkeypatch):
    for actor in ("ALICE", "BOB"):
        monkeypatch.setenv("OWA_NATIVE_STREAM_TEST_" + actor, "controlled-stream-" + actor)
    config = configuration(
        max_events=256, max_bytes=4_194_304, max_event_bytes=262_144, queue_size=8
    )
    config.execution_authorization.policy.rules[0].actions.extend(
        ["event.emit", "workflow.run", "tool.invoke"]
    )
    config.model.bounds = ProviderBoundsConfig()
    model = SelectedModel()
    services = RuntimeServices(config, model=model, database_root=tmp_path)
    engine = LangGraphWorkflowEngine()
    await engine.initialize(services)
    assert engine.native.task_nodes_available
    yield services, engine, model
    await engine.shutdown()
    services.close()


async def observe(runtime, plan, value):
    """Run a plan and return its result and events, with messages and tool calls numbered."""
    services, engine, _ = runtime
    handle = services.invocations.create(
        engine="langgraph",
        session_id=None,
        user_id=None,
        owner_principal="alice",
        workflow_name=plan.name,
        workflow_version=plan.version,
        workflow_fingerprint=plan.fingerprint,
    )
    with authority_scope(authority(services, "alice")):
        result = await asyncio.wait_for(engine.invoke(plan, handle, value), timeout=20)
    entry = services.native_streams._entries.get(handle.invocation_id)
    events, messages, calls = [], {}, {}
    if entry is not None:
        backlog, _ = entry.log.subscribe()
        for frame in backlog:
            event = json.loads(frame.payload)
            data = event["data"]
            if event["mode"] == "tasks":
                data = data["status"]
            elif event["mode"] == "messages":
                data = {**data, "message": messages.setdefault(data["message"], len(messages))}
            elif event["mode"] == "tools":
                data = {**data, "call": calls.setdefault(data["call"], len(calls))}
            events.append([event["mode"], event["scope"], event["task_reference"], data])
    return result, events


def by_scope(events):
    scopes = defaultdict(list)
    for event in events:
        scopes[event[1]].append(event)
    return scopes


@pytest.mark.asyncio
@pytest.mark.parametrize("case", FIXTURE["runs"], ids=lambda case: case["id"])
async def test_same_native_events_match_python(runtime, case):
    services, _, model = runtime
    if case.get("acting"):
        model.selected = ActingModel()
        services.agent_tools = ("act",)
        # Below the common tool boundary, which reports the calls.
        services._invoke_authorized_tool = model.selected.invoke_tool
    else:
        script = case.get("model", {})
        model.selected = FakeModel(script.get("responses"), failures=script.get("failures", 0))
        tools = case.get("tools", {})
        services.agent_tools = tuple(tools)

        async def invoke_tool(name, arguments):
            if tools[name].get("failures"):
                raise ToolError("controlled fake tool failure")
            return tools[name]["results"].pop(0)

        services._invoke_authorized_tool = invoke_tool
    for workflow in case.get("workflows", []):
        services.workflow_catalog.register(workflow)
    owa = {
        "nativeExtensions": [
            {
                "name": "langgraph." + name.rstrip("?"),
                "version": "1.0.0",
                "required": not name.endswith("?"),
            }
            for name in case["extensions"]
        ]
    }
    if "declared" in case:
        owa["nativeExtensionData"] = {
            "langgraph.streams.custom@1.0.0": {"events": case["declared"]}
        }
    result, events = await observe(runtime, compile_workflow(source(case, owa)), case["input"])
    if "error" in case:
        assert result.status == "faulted" and result.error == case["error"]
    else:
        assert result.status == "completed", result.error
        assert result.output == case["output"]
    # Branches of a fork run at the same time, so only the order within a scope is fixed.
    if any("/fork/" in event[1] for event in case["events"]):
        assert by_scope(events) == by_scope(case["events"])
    else:
        assert events == case["events"]


@pytest.mark.asyncio
async def test_same_extension_declarations_match_python(runtime):
    _, engine, _ = runtime
    for case in FIXTURE["declarations"]:
        try:
            plan = compile_workflow(source(case, case["owa"]))
            engine._verify_workflow_capabilities(plan)
        except OwaError as error:
            actual = {"code": error.code, "message": error.message, "details": error.details}
            assert actual == case.get("error"), case["id"]
        else:
            assert "error" not in case, case["id"]
            result, events = await observe(runtime, plan, {"n": 1})
            assert result.output == {"x": 1} and bool(events) is case["observed"], case["id"]
