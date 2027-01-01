"""Agent tool calls reach the original owner through the SDK's native tools mode."""

from __future__ import annotations

import asyncio
import copy
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
from open_workflow_agent.errors import OwaError, ToolError
from open_workflow_agent.execution_authority import authority_scope
from open_workflow_agent.workflow import compile_workflow

pytest.importorskip("langgraph.graph")
from native_stream_test_support import (
    ToolModel,
    authority,
    tool_waiting_workflow,
    with_tools,
    workflow,
)
from test_native_stream_api import client_for, frames, invoke, stream_runtime  # noqa: F401

STORES = pytest.mark.parametrize(
    "stream_runtime",
    [("sqlite", {"max_events": 128}), ("postgresql", {"max_events": 128})],
    indirect=True,
)
AGENT = "agent:1.0.0@default"
TOOL = ToolModel.NAME
ASK = [{"ask": {"call": AGENT}}]


def prepare(runtime, model, monkeypatch, search=None):
    services, _ = runtime
    services.model = model
    services.config.execution_authorization.policy.rules[0].actions.extend(
        ["tool.invoke", "knowledge.search"]
    )
    if search is not None:
        monkeypatch.setattr(services, "_search_knowledge", search)
    return services


def by_call(events):
    """Return each call's (scope, task, tool, statuses) in the order of their starts."""
    result = {}
    for event in events:
        assert event["mode"] == "tools"
        data = event["data"]
        assert set(data) == {"call", "tool", "status"}
        call = result.setdefault(
            data["call"], [event["scope"], event["task_reference"], data["tool"], []]
        )
        assert call[:3] == [event["scope"], event["task_reference"], data["tool"]]
        call[3].append(data["status"])
    return [tuple(call) for call in result.values()]


async def observed(client, owner, mode="tools"):
    response = await client.get(
        f"/v1/invocations/{owner.invocation_id}/stream", params={"mode": mode}
    )
    assert response.status_code == 200, response.text
    return response, frames(response)


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("required", [True, False])
async def test_tool_stream_requires_opt_in_and_hides_private_data(
    stream_runtime,  # noqa: F811
    required,
    monkeypatch,
):
    async def search(payload, _context):
        assert payload == {"query": "private-query"}
        return ["private-result"]

    model = ToolModel(2, batch=2)
    prepare(stream_runtime, model, monkeypatch, search)
    plan = with_tools(workflow(task_stream=True), required=required, do=ASK)
    owner, _ = await invoke(stream_runtime, plan=plan)
    async with client_for(stream_runtime) as client:
        caps = (await client.get("/v1/capabilities")).json()
        assert "langgraph.streams.tools@1.0.0" in caps["nativeExtensions"]
        contract = caps["features"]["nativeStreaming"]
        assert contract["toolModeProfile"] == "langgraph.streams.tools@1.0.0"
        assert "tools" in contract["modes"]
        response, events = await observed(client, owner)
        call = ("/do", "/do/0/ask", TOOL, ["started", "completed"])
        assert by_call(events) == ([call] * 4 if required else [])
        for private in ("private-", "langgraph", "checkpoint"):
            assert private not in response.text
        assert re.search("task_[0-9a-f]{64}", response.text) is None
        _, everything = await observed(client, owner, "all")
        own = [item for item in everything if item["mode"] == "tools"]
        assert own == events
        if required:
            # The calls happen between the start and the end of their task.
            states = [item["mode"] for item in everything if item["mode"] in {"tasks", "tools"}]
            assert states == ["tasks", *["tools"] * 8, "tasks"]
    async with client_for(stream_runtime, "bob") as client:
        denied = await client.get(f"/v1/invocations/{owner.invocation_id}/stream")
        assert denied.status_code == 404
    assert len(model.calls) == 3


@pytest.mark.asyncio
@STORES
async def test_tool_start_is_live_while_the_tool_runs(stream_runtime, monkeypatch):  # noqa: F811
    gate = asyncio.Event()

    async def search(_payload, _context):
        await gate.wait()
        return []

    services = prepare(stream_runtime, ToolModel(), monkeypatch, search)
    running = asyncio.create_task(invoke(stream_runtime, plan=with_tools(workflow(), do=ASK)))
    try:
        async with asyncio.timeout(30):
            while not services.native_streams._entries:
                await asyncio.sleep(0.01)
            [entry] = services.native_streams._entries.values()
            backlog, subscription = entry.log.subscribe()
            seen = [frame.payload for frame in backlog]
            while not any(b'"mode":"tools"' in payload for payload in seen):
                seen.append((await subscription.receive(timeout=30)).payload)
            assert b'"status":"started"' in seen[-1] and not running.done()
    finally:
        gate.set()
    owner, _ = await running
    assert services.invocations.get(owner.invocation_id).status == "completed"


@pytest.mark.asyncio
@STORES
async def test_failed_tool_is_reported_without_its_error(stream_runtime, monkeypatch):  # noqa: F811
    async def search(_payload, _context):
        raise ToolError("private-failure")

    prepare(stream_runtime, ToolModel(), monkeypatch, search)
    attempt = {"try": ASK, "catch": {"do": [{"caught": {"set": {"caught": True}}}]}}
    owner, _ = await invoke(stream_runtime, plan=with_tools(workflow(), do=[{"attempt": attempt}]))
    async with client_for(stream_runtime) as client:
        response, events = await observed(client, owner)
    [(_, task, tool, statuses)] = by_call(events)
    assert (task.rsplit("/", 1)[1], tool, statuses) == ("ask", TOOL, ["started", "faulted"])
    assert "private-" not in response.text


@pytest.mark.asyncio
@STORES
async def test_unknown_tool_name_from_the_model_is_not_reported(
    stream_runtime,  # noqa: F811
    monkeypatch,
):
    prepare(stream_runtime, ToolModel(name="private-name"), monkeypatch)
    attempt = {"try": ASK, "catch": {"do": [{"caught": {"set": {"caught": True}}}]}}
    owner, _ = await invoke(stream_runtime, plan=with_tools(workflow(), do=[{"attempt": attempt}]))
    async with client_for(stream_runtime) as client:
        _, events = await observed(client, owner)
    assert events == []


@pytest.mark.asyncio
@STORES
async def test_cancelled_tool_is_not_reported_as_failed(stream_runtime, monkeypatch):  # noqa: F811
    entered = asyncio.Event()

    async def search(_payload, _context):
        entered.set()
        await asyncio.Event().wait()

    services = prepare(stream_runtime, ToolModel(), monkeypatch, search)
    running = asyncio.create_task(invoke(stream_runtime, plan=with_tools(workflow(), do=ASK)))
    await asyncio.wait_for(entered.wait(), 30)
    [entry] = services.native_streams._entries.values()

    def tools():
        payloads = [frame.payload for _, frame in entry.log._events]
        return [payload for payload in payloads if b'"mode":"tools"' in payload]

    async with asyncio.timeout(30):
        while not tools():
            await asyncio.sleep(0.01)
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
    [started] = tools()
    assert b'"status":"started"' in started
    assert entry.log._failure is None


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("subgraphs", [True, False])
async def test_tool_stream_attributes_nested_scopes_once(
    stream_runtime,  # noqa: F811
    subgraphs,
    monkeypatch,
):
    prepare(stream_runtime, ToolModel(), monkeypatch)
    plan = with_tools(
        workflow(),
        do=[
            {"outer": {"do": [{"child": {"call": AGENT}}, {"inner": {"do": ASK}}]}},
            {"root": {"call": AGENT}},
        ],
    )
    if subgraphs:
        source = copy.deepcopy(plan.source)
        source["document"]["metadata"]["owa"]["nativeExtensions"].append(
            {"name": "langgraph.streams.subgraphs", "version": "1.0.0"}
        )
        plan = compile_workflow(source)
    owner, _ = await invoke(stream_runtime, plan=plan)
    async with client_for(stream_runtime) as client:
        _, events = await observed(client, owner)
    done = ["started", "completed"]
    assert by_call(events) == [
        ("/do/0/outer/do", "/do/0/outer/do/0/child", TOOL, done),
        ("/do/0/outer/do/1/inner/do", "/do/0/outer/do/1/inner/do/0/ask", TOOL, done),
        ("/do", "/do/1/root", TOOL, done),
    ]


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("send", [True, False])
async def test_tool_stream_separates_concurrent_fork_branches(
    stream_runtime,  # noqa: F811
    send,
    monkeypatch,
):
    both = asyncio.Barrier(2)

    async def search(_payload, _context):
        # Both calls are open at once, so neither can end as the other.
        await asyncio.wait_for(both.wait(), 30)
        return []

    prepare(stream_runtime, ToolModel(), monkeypatch, search)
    branches = [{"left": {"call": AGENT}}, {"right": {"call": AGENT}}]
    plan = with_tools(workflow(), do=[{"fan": {"fork": {"branches": branches}}}])
    if send:
        source = copy.deepcopy(plan.source)
        source["document"]["metadata"]["owa"]["nativeExtensions"].append(
            {"name": "langgraph.send", "version": "1.0.0"}
        )
        plan = compile_workflow(source)
    owner, _ = await invoke(stream_runtime, plan=plan)
    async with client_for(stream_runtime) as client:
        _, events = await observed(client, owner)
    calls = by_call(events)
    assert [call[3] for call in calls] == [["started", "completed"]] * 2
    assert {call[1].rsplit("/", 1)[1] for call in calls} == {"left", "right"}


@pytest.mark.asyncio
@STORES
async def test_tool_stream_resume_does_not_repeat_completed_calls(
    stream_runtime,  # noqa: F811
    monkeypatch,
):
    model = ToolModel()
    services = prepare(stream_runtime, model, monkeypatch)
    _, engine = stream_runtime
    do = [*ASK, {"pause": {"wait": {"seconds": 300}}}, {"again": {"call": AGENT}}]
    owner, plan = await invoke(stream_runtime, plan=with_tools(workflow(), do=do))
    async with client_for(stream_runtime) as client:
        _, before = await observed(client, owner)
        assert len(before) == 2
        with authority_scope(authority(services, "alice")):
            result = await engine.resume(owner, {}, plan)
        assert result.status == "completed", result.error
        _, events = await observed(client, owner)
    assert events[:2] == before
    assert [call[1] for call in by_call(events)] == ["/do/0/ask", "/do/2/again"]
    assert len(model.calls) == 4


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("failure", ["callback", "projection"])
async def test_tool_observation_failure_does_not_change_workflow_execution(
    stream_runtime,  # noqa: F811
    failure,
    monkeypatch,
):
    from open_workflow_agent_langgraph import native_tools

    model = ToolModel()
    services = prepare(stream_runtime, model, monkeypatch)

    def broken(*args, **kwargs):
        raise ValueError("controlled observation failure")

    target = {
        "callback": "get_async_callback_manager_for_config",
        "projection": "project_tool_call",
    }[failure]
    monkeypatch.setattr(native_tools, target, broken)
    owner, _ = await invoke(stream_runtime, plan=with_tools(workflow(), do=ASK))
    record = services.invocations.get(owner.invocation_id)
    assert record.status == "completed" and record.output == {"answer": "done"}
    assert len(model.calls) == 2
    async with client_for(stream_runtime) as client:
        response = await client.get(f"/v1/invocations/{owner.invocation_id}/stream")
        assert response.status_code == 409, response.text


@pytest.mark.asyncio
@STORES
async def test_tool_stream_requires_base_profile_before_invocation(
    stream_runtime,  # noqa: F811
    monkeypatch,
):
    model = ToolModel()
    prepare(stream_runtime, model, monkeypatch)
    source = copy.deepcopy(with_tools(workflow(), do=ASK).source)
    extensions = source["document"]["metadata"]["owa"]["nativeExtensions"]
    extensions[:] = [item for item in extensions if item["name"] == "langgraph.streams.tools"]
    with pytest.raises(OwaError, match="base native stream profile"):
        await invoke(stream_runtime, plan=compile_workflow(source))
    assert model.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stream_runtime",
    [
        (backend, {"max_events": 128, "allow_children": True})
        for backend in ("sqlite", "postgresql")
    ],
    indirect=True,
)
@pytest.mark.parametrize("declared", [True, False])
async def test_child_invocation_tools_are_not_reported_to_its_parent(
    stream_runtime,  # noqa: F811
    declared,
    monkeypatch,
):
    model = ToolModel()
    services = prepare(stream_runtime, model, monkeypatch)
    child = copy.deepcopy(workflow().source)
    child["document"]["name"] = "tool-child"
    child["do"] = [{"private": {"call": AGENT}}]
    if declared:
        child = with_tools(compile_workflow(child)).source
    else:
        child["document"].pop("metadata")
    services.workflow_catalog.register(child)
    reference = {key: child["document"][key] for key in ("namespace", "name", "version")}
    do = [{"delegate": {"run": {"workflow": reference}}}, {"own": {"call": AGENT}}]
    owner, _ = await invoke(stream_runtime, plan=with_tools(workflow(), do=do))
    async with client_for(stream_runtime) as client:
        _, events = await observed(client, owner)
    assert by_call(events) == [("/do", "/do/1/own", TOOL, ["started", "completed"])]
    assert len(model.calls) == 4


@pytest.mark.asyncio
@STORES
async def test_process_exit_loses_tool_replay_but_not_native_resume(
    stream_runtime,  # noqa: F811
    tmp_path,
    monkeypatch,
):
    model = ToolModel()
    services = prepare(stream_runtime, model, monkeypatch)
    _, engine = stream_runtime
    request, result_path = tmp_path / "request.json", tmp_path / "result.json"
    request.write_text(
        json.dumps(
            {
                "config": services.config.model_dump(mode="json", exclude={"sandbox"}),
                "root": str(services.database_root) if services.database_root is not None else None,
                "tool_stream": True,
            }
        ),
        encoding="utf-8",
    )
    worker = await asyncio.to_thread(
        subprocess.run,
        [
            sys.executable,
            str(Path(__file__).with_name("native_stream_restart_worker.py")),
            str(request),
            str(result_path),
        ],
        capture_output=True,
        text=True,
        timeout=60,
        cwd=Path(__file__).resolve().parents[2],
    )
    assert worker.returncode == 0, worker.stderr[-4000:]
    previous = json.loads(result_path.read_text(encoding="utf-8"))
    owner = services.invocations.get(previous["invocation_id"])
    assert owner.status == "waiting"
    with authority_scope(authority(services, "alice")):
        result = await engine.resume(owner, {}, tool_waiting_workflow())
    assert result.status == "completed", result.error
    async with client_for(stream_runtime) as client:
        absent = await client.get(
            f"/v1/invocations/{owner.invocation_id}/stream",
            headers={"Last-Event-ID": previous["cursor"]},
        )
        assert absent.status_code == 409
        # The finished tool call is neither repeated nor reconstructed as events.
        _, events = await observed(client, owner)
        assert events == []
    assert model.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stream_runtime",
    [
        (backend, {"max_events": 64, "lineage": True, "lineage_timeout": 30})
        for backend in ("sqlite", "postgresql")
    ],
    indirect=True,
)
async def test_replay_target_does_not_repeat_retained_tool_calls(
    stream_runtime,  # noqa: F811
    monkeypatch,
):
    model = ToolModel()
    services = prepare(stream_runtime, model, monkeypatch)
    source = with_tools(
        workflow(checkpoint_stream=True),
        do=[{"kept": {"call": AGENT}}, {"after": {"call": AGENT}}],
    ).source
    metadata = source["document"]["metadata"]["owa"]
    metadata["nativeExtensions"].append({"name": "langgraph.state.replay", "version": "1.0.0"})
    metadata["nativeExtensionData"] = {
        "langgraph.state.replay@1.0.0": {
            "authorizationPolicyRef": services.config.execution_authorization.id,
            "replayEffectPolicy": "reexecute",
        }
    }
    owner, _ = await invoke(stream_runtime, plan=compile_workflow(source))
    path = f"/v1/invocations/{owner.invocation_id}"
    async with client_for(stream_runtime) as client:
        history = await client.get(path + "/states")
        reference = next(
            item["reference"]
            for item in history.json()["items"]
            if item["root_task_visits"] == {"/do/0/kept": 1}
        )
        accepted = await client.post(
            path + "/state-replays",
            headers={"Idempotency-Key": "tools"},
            json={"reference": reference, "acknowledge_reexecution": True},
        )
        assert accepted.status_code == 202, accepted.text
        target = services.invocations.get(accepted.json()["invocation_id"])
        async with asyncio.timeout(120):
            while target.status not in {"completed", "faulted", "cancelled"}:
                await asyncio.sleep(0.1)
                target = services.invocations.get(target.invocation_id)
        assert target.status == "completed"
        _, events = await observed(client, target)
    assert by_call(events) == [("/do", "/do/1/after", TOOL, ["started", "completed"])]
    assert len(model.calls) == 6


def test_tool_projection_rejects_foreign_native_payloads():
    from open_workflow_agent_langgraph.native_tools import project_tool_call

    started = {"event": "tool-started", "tool_call_id": "task_x:" + "a" * 32, "tool_name": TOOL}
    assert project_tool_call(started) == (
        "task_x",
        {"call": "a" * 32, "tool": TOOL, "status": "started"},
    )
    for payload in (
        None,
        {},
        {**started, "event": "tool-output-delta"},
        {**started, "event": ["tool-started"]},
        {**started, "input": {}},
        {**started, "tool_call_id": 1},
        {**started, "tool_call_id": "a" * 32},
        {**started, "tool_call_id": ":" + "a" * 32},
        {"event": "tool-finished", "tool_call_id": "task_x:" + "a" * 32, "tool_name": TOOL},
    ):
        with pytest.raises(ValueError, match="unsupported native tool"):
            project_tool_call(payload)
