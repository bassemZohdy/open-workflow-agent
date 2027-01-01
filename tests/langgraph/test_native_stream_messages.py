"""Model text reaches the original owner through the SDK's native messages mode."""

from __future__ import annotations

import asyncio
import copy
import json
import subprocess
import sys
from pathlib import Path

import pytest
from open_workflow_agent.credential_guard import credential_scope
from open_workflow_agent.errors import OwaError
from open_workflow_agent.execution_authority import authority_scope
from open_workflow_agent.model_text import observe_model_text
from open_workflow_agent.workflow import compile_workflow

pytest.importorskip("langgraph.graph")
from native_stream_test_support import (
    authority,
    loop_subgraph_waiting_workflow,
    try_subgraph_waiting_workflow,
    with_messages,
    workflow,
)
from test_native_stream_api import client_for, frames, invoke, stream_runtime  # noqa: F401

STORES = pytest.mark.parametrize(
    "stream_runtime",
    [("sqlite", {"max_events": 128}), ("postgresql", {"max_events": 128})],
    indirect=True,
)
LLM = "llm:1.0.0@default"


class FragmentModel:
    """Deterministic provider which publishes text while its call is pending."""

    def __init__(self, fragments=("one ", "two"), *, gate=None):
        self.fragments = fragments
        self.gate = gate
        self.calls = []

    async def complete(self, prompt, *, options=None):
        self.calls.append(prompt)
        with credential_scope():
            async with observe_model_text() as text:
                for index, fragment in enumerate(self.fragments):
                    if index and self.gate is not None:
                        await self.gate.wait()
                    if text is not None:
                        await text.feed(fragment)
                if text is not None:
                    await text.finish()
        return {"answer": "".join(self.fragments), "count": len(self.calls)}


class ToolModel(FragmentModel):
    """Asks for one tool call before the text of each agent answer."""

    async def complete(self, prompt, *, options=None):
        if isinstance(prompt, dict) and prompt.get("tools") and "tool_results" not in prompt:
            self.calls.append(prompt)
            arguments = {"query": "private-query"}
            return {"tool_call": {"name": "search_knowledge", "arguments": arguments}}
        return await super().complete(prompt, options=options)


def allow_tools(services):
    services.config.execution_authorization.policy.rules[0].actions.extend(
        ["tool.invoke", "knowledge.search"]
    )


def by_message(events):
    """Return each message's (scope, task, text), checking its fragment order."""
    result = {}
    for event in events:
        assert event["mode"] == "messages"
        assert set(event["data"]) == {"message", "index", "text"}
        message = result.setdefault(
            event["data"]["message"], [event["scope"], event["task_reference"], []]
        )
        assert message[:2] == [event["scope"], event["task_reference"]]
        assert event["data"]["index"] == len(message[2])
        message[2].append(event["data"]["text"])
    return [(scope, task, "".join(parts)) for scope, task, parts in result.values()]


async def observed(client, owner, mode="messages", **kwargs):
    response = await client.get(
        f"/v1/invocations/{owner.invocation_id}/stream", params={"mode": mode}, **kwargs
    )
    assert response.status_code == 200, response.text
    return response, frames(response)


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("required", [True, False])
async def test_message_stream_requires_opt_in_and_reports_ordered_fragments(
    stream_runtime,  # noqa: F811
    required,
):
    services, _ = stream_runtime
    services.model = model = FragmentModel()
    owner, _ = await invoke(stream_runtime, plan=with_messages(workflow(), required=required))
    async with client_for(stream_runtime) as client:
        caps = (await client.get("/v1/capabilities")).json()
        assert "langgraph.streams.messages@1.0.0" in caps["nativeExtensions"]
        contract = caps["features"]["nativeStreaming"]
        assert contract["messageModeProfile"] == "langgraph.streams.messages@1.0.0"
        assert "messages" in contract["modes"]
        response, events = await observed(client, owner)
        assert by_message(events) == ([("/do", "/do/1/answer", "one two")] if required else [])
        assert len(events) == (2 if required else 0)
        assert "langgraph" not in response.text and "checkpoint" not in response.text
        # The other declared modes keep their own observations.
        _, updates = await observed(client, owner, "updates")
        assert [item["task_reference"] for item in updates] == [
            "/do/0/first",
            "/do/1/answer",
            "/do/2/last",
        ]
    async with client_for(stream_runtime, "bob") as client:
        denied = await client.get(f"/v1/invocations/{owner.invocation_id}/stream")
        assert denied.status_code == 404
    assert len(model.calls) == 1


@pytest.mark.asyncio
@STORES
async def test_message_fragments_are_live_before_the_model_returns(stream_runtime):  # noqa: F811
    services, _ = stream_runtime
    gate = asyncio.Event()
    services.model = FragmentModel(gate=gate)
    running = asyncio.create_task(invoke(stream_runtime, plan=with_messages(workflow())))
    registry = services.native_streams
    try:
        async with asyncio.timeout(30):
            while not registry._entries:
                await asyncio.sleep(0.01)
            [entry] = registry._entries.values()
            backlog, subscription = entry.log.subscribe()
            seen = [frame.payload for frame in backlog]
            while not any(b'"mode":"messages"' in payload for payload in seen):
                seen.append((await subscription.receive(timeout=30)).payload)
            assert b'"text":"one "' in seen[-1] and not running.done()
    finally:
        gate.set()
    owner, _ = await running
    assert services.invocations.get(owner.invocation_id).status == "completed"


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("subgraphs", [True, False])
async def test_message_stream_attributes_nested_scopes_once(
    stream_runtime,  # noqa: F811
    subgraphs,
):
    services, _ = stream_runtime
    services.model = model = FragmentModel()
    plan = with_messages(
        workflow(task_stream=True),
        do=[
            {
                "outer": {
                    "do": [
                        {"child": {"call": LLM}},
                        {"inner": {"do": [{"deep": {"call": LLM}}]}},
                    ]
                }
            },
            {"root": {"call": LLM}},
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
    assert by_message(events) == [
        ("/do/0/outer/do", "/do/0/outer/do/0/child", "one two"),
        ("/do/0/outer/do/1/inner/do", "/do/0/outer/do/1/inner/do/0/deep", "one two"),
        ("/do", "/do/1/root", "one two"),
    ]
    assert len(model.calls) == 3


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("send", [True, False])
async def test_message_stream_separates_concurrent_fork_branches(
    stream_runtime,  # noqa: F811
    send,
):
    services, _ = stream_runtime
    services.model = FragmentModel()
    plan = with_messages(
        workflow(),
        do=[{"fan": {"fork": {"branches": [{"left": {"call": LLM}}, {"right": {"call": LLM}}]}}}],
    )
    if send:
        source = copy.deepcopy(plan.source)
        source["document"]["metadata"]["owa"]["nativeExtensions"].append(
            {"name": "langgraph.send", "version": "1.0.0"}
        )
        plan = compile_workflow(source)
    owner, _ = await invoke(stream_runtime, plan=plan)
    async with client_for(stream_runtime) as client:
        _, events = await observed(client, owner)
    messages = by_message(events)
    assert [text for _, _, text in messages] == ["one two", "one two"]
    assert {task.rsplit("/", 1)[1] for _, task, _ in messages} == {"left", "right"}


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("shape", ["root", "loop", "try"])
async def test_message_stream_resume_does_not_repeat_completed_text(
    stream_runtime,  # noqa: F811
    shape,
):
    services, engine = stream_runtime
    services.model = model = FragmentModel()
    plan, expected = {
        "root": (workflow(waiting=True), 1),
        "loop": (loop_subgraph_waiting_workflow(), 2),
        "try": (try_subgraph_waiting_workflow(fault=True), 2),
    }[shape]
    owner, plan = await invoke(stream_runtime, plan=with_messages(plan))
    async with client_for(stream_runtime) as client:
        _, before = await observed(client, owner)
        assert len(by_message(before)) == 1
        for _ in range(expected):
            with authority_scope(authority(services, "alice")):
                result = await engine.resume(owner, {}, plan)
            assert result.status in {"waiting", "completed"}, result.error
        assert result.status == "completed"
        _, events = await observed(client, owner)
        assert events[: len(before)] == before
        assert [text for _, _, text in by_message(events)] == ["one two"] * expected
        _, after = await observed(client, owner, headers={"Last-Event-ID": before[-1]["id"]})
        assert after == events[len(before) :]
    assert len(model.calls) == expected


@pytest.mark.asyncio
@STORES
async def test_message_stream_covers_each_agent_model_round(stream_runtime):  # noqa: F811
    services, _ = stream_runtime
    services.model.response = "agent answer"
    owner, _ = await invoke(
        stream_runtime,
        plan=with_messages(workflow(), do=[{"ask": {"call": "agent:1.0.0@default"}}]),
    )
    async with client_for(stream_runtime) as client:
        _, events = await observed(client, owner)
    assert by_message(events) == [("/do", "/do/0/ask", "agent answer")]


@pytest.mark.asyncio
@STORES
@pytest.mark.parametrize("failure", ["callback", "projection", "frame"])
async def test_message_observation_failure_does_not_change_workflow_execution(
    stream_runtime,  # noqa: F811
    failure,
    monkeypatch,
):
    from open_workflow_agent_langgraph import native_messages

    services, _ = stream_runtime
    services.model = model = FragmentModel()

    def broken(*args, **kwargs):
        raise ValueError("controlled observation failure")

    if failure == "callback":
        monkeypatch.setattr(native_messages, "get_async_callback_manager_for_config", broken)
    elif failure == "projection":
        monkeypatch.setattr(native_messages, "project_message", broken)
    else:
        # Escaped control characters expand past the frame bound.
        model.fragments = ("\x01" * 4096 * 4,)
        services.native_streams.configuration.max_event_bytes = 1024
        services.native_streams._policy["max_event_bytes"] = 1024
        services.config.observability.native_streams.max_event_bytes = 1024
    owner, _ = await invoke(stream_runtime, plan=with_messages(workflow()))
    record = services.invocations.get(owner.invocation_id)
    assert record.status == "completed" and record.output == {"done": True}
    assert len(model.calls) == 1
    async with client_for(stream_runtime) as client:
        response = await client.get(f"/v1/invocations/{owner.invocation_id}/stream")
        assert response.status_code == 409, response.text


@pytest.mark.asyncio
@STORES
async def test_message_stream_requires_base_profile_before_invocation(
    stream_runtime,  # noqa: F811
):
    services, _ = stream_runtime
    source = copy.deepcopy(with_messages(workflow()).source)
    extensions = source["document"]["metadata"]["owa"]["nativeExtensions"]
    extensions[:] = [item for item in extensions if item["name"] == "langgraph.streams.messages"]
    with pytest.raises(OwaError, match="base native stream profile"):
        await invoke(stream_runtime, plan=compile_workflow(source))
    assert services.model.calls == []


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
async def test_child_invocation_text_is_not_reported_to_its_parent(
    stream_runtime,  # noqa: F811
    declared,
):
    services, _ = stream_runtime
    services.model = model = FragmentModel()
    child = copy.deepcopy(workflow().source)
    child["document"]["name"] = "message-child"
    child["do"] = [{"private": {"call": LLM}}]
    if declared:
        child = with_messages(compile_workflow(child)).source
    else:
        child["document"].pop("metadata")
    services.workflow_catalog.register(child)
    reference = {key: child["document"][key] for key in ("namespace", "name", "version")}
    owner, _ = await invoke(
        stream_runtime,
        plan=with_messages(
            workflow(),
            do=[{"delegate": {"run": {"workflow": reference}}}, {"own": {"call": LLM}}],
        ),
    )
    async with client_for(stream_runtime) as client:
        _, events = await observed(client, owner)
    assert by_message(events) == [("/do", "/do/1/own", "one two")]
    assert len(model.calls) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stream_runtime",
    [
        (backend, {"max_events": 64, "lineage": True, "lineage_timeout": 30})
        for backend in ("sqlite", "postgresql")
    ],
    indirect=True,
)
async def test_replay_target_does_not_repeat_retained_message_text(
    stream_runtime,  # noqa: F811
):
    services, _ = stream_runtime
    services.model = model = FragmentModel()
    source = with_messages(
        workflow(checkpoint_stream=True),
        do=[
            {"kept": {"call": LLM}},
            {"after": {"call": LLM}},
        ],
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
            headers={"Idempotency-Key": "messages"},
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
    assert by_message(events) == [("/do", "/do/1/after", "one two")]
    assert len(model.calls) == 3


@pytest.mark.asyncio
@STORES
async def test_process_exit_loses_message_replay_but_not_native_resume(
    stream_runtime,  # noqa: F811
    tmp_path,
):
    services, engine = stream_runtime
    request, result_path = tmp_path / "request.json", tmp_path / "result.json"
    request.write_text(
        json.dumps(
            {
                "config": services.config.model_dump(mode="json", exclude={"sandbox"}),
                "root": str(services.database_root) if services.database_root is not None else None,
                "message_stream": True,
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
        result = await engine.resume(owner, {}, with_messages(workflow(waiting=True)))
    assert result.status == "completed", result.error
    async with client_for(stream_runtime) as client:
        absent = await client.get(
            f"/v1/invocations/{owner.invocation_id}/stream",
            headers={"Last-Event-ID": previous["cursor"]},
        )
        assert absent.status_code == 409
        # The completed model effect is neither repeated nor reconstructed as text.
        _, events = await observed(client, owner)
        assert events == []
    assert services.model.calls == []


MODES = (
    "values",
    "updates",
    "tasks",
    "checkpoints",
    "debug",
    "custom",
    "subgraphs",
    "messages",
    "tools",
)


def every_mode_plan(*, waiting=False):
    """All stream profiles, nested model and tool calls and a channel which no task reads."""
    source = copy.deepcopy(
        with_messages(
            workflow(
                task_stream=True, checkpoint_stream=True, debug_stream=True, custom_stream=True
            )
        ).source
    )
    owa = source["document"]["metadata"]["owa"]
    owa["nativeExtensions"].extend(
        [
            {"name": "langgraph.streams.subgraphs", "version": "1.0.0"},
            {"name": "langgraph.streams.tools", "version": "1.0.0"},
            {"name": "langgraph.channels", "version": "1.0.0"},
        ]
    )
    owa["nativeExtensionData"] = {
        "langgraph.streams.custom@1.0.0": {
            "events": [{"task": "/do/1", "name": "nested_done", "data": {"literal": "ready"}}]
        },
        "langgraph.channels@1.0.0": {
            "channels": [
                {
                    "id": "hidden_items",
                    "reducer": "append",
                    "initial": ["private-seed"],
                    "writes": [{"task": "/do/0"}],
                }
            ],
            "reads": [],
        },
    }
    pause = [{"pause": {"wait": {"seconds": 300}}}] if waiting else []
    source["do"] = [
        {"first": {"set": '${ ["first"] }'}},
        {
            "outer": {
                "do": [
                    {"child": {"call": LLM}},
                    {"inner": {"do": [{"deep": {"call": "agent:1.0.0@default"}}]}},
                ]
            }
        },
        *pause,
        {"last": {"set": {"done": True}}},
    ]
    return compile_workflow(source)


def every_mode_order():
    """The whole sequence of (mode, scope, task), as the SDK emits it."""
    first, outer, last = "/do/0/first", "/do/1/outer", "/do/2/last"
    child, inner = outer + "/do/0/child", outer + "/do/1/inner"
    deep = inner + "/do/0/deep"
    checkpoint = [("checkpoints", "/do", None), ("debug", "/do", None)]

    def values(scope):
        return [("values", scope, None)]

    def started(scope, task):
        return [("tasks", scope, task), ("debug", scope, task)]

    def finished(scope, task):
        return [("updates", scope, task), *started(scope, task)]

    def model(scope, task, tools=0):
        called = [("tools", scope, task)] * tools + [("messages", scope, task)] * 2
        return [*started(scope, task), *called, *finished(scope, task), ("subgraphs", scope, task)]

    return [
        *checkpoint,
        *values("/do"),
        *checkpoint,
        *started("/do", first),
        *finished("/do", first),
        *values("/do"),
        *checkpoint,
        *started("/do", outer),
        *values(outer + "/do"),
        *model(outer + "/do", child),
        *values(outer + "/do"),
        *started(outer + "/do", inner),
        *values(inner + "/do"),
        *model(inner + "/do", deep, tools=2),
        *values(inner + "/do"),
        *finished(outer + "/do", inner),
        ("subgraphs", outer + "/do", inner),
        *values(outer + "/do"),
        ("custom", "/do", outer),
        *finished("/do", outer),
        *values("/do"),
        *checkpoint,
        *started("/do", last),
        *finished("/do", last),
        *values("/do"),
        *checkpoint,
    ]


ALL_MODES = pytest.mark.parametrize(
    "stream_runtime",
    [
        (store, {"max_events": 256, "queue_size": 1, "state": True})
        for store in ("sqlite", "postgresql")
    ],
    indirect=True,
)


@pytest.mark.asyncio
@ALL_MODES
async def test_every_mode_together_keeps_one_order_and_hides_private_state(
    stream_runtime,  # noqa: F811
):
    services, _ = stream_runtime
    allow_tools(services)
    services.model = model = ToolModel()
    services.config.execution_authorization.policy.rules[0].actions.append("events.read")
    owner, _ = await invoke(stream_runtime, plan=every_mode_plan())
    async with client_for(stream_runtime) as client:
        response, events = await observed(client, owner, "all")
        assert [(e["mode"], e["scope"], e["task_reference"]) for e in events] == every_mode_order()
        assert {event["mode"] for event in events} == set(MODES)
        assert [int(event["id"].rpartition(":")[2]) for event in events] == list(
            range(1, len(events) + 1)
        )
        for mode in MODES:
            _, only = await observed(client, owner, mode)
            assert only == [event for event in events if event["mode"] == mode]
        # A reader can continue after any event, between two fragments of a message too.
        middle = next(i for i, event in enumerate(events) if event["mode"] == "messages")
        _, rest = await observed(
            client, owner, "all", headers={"Last-Event-ID": events[middle]["id"]}
        )
        assert rest == events[middle + 1 :]
        state = (await client.get(f"/v1/invocations/{owner.invocation_id}/state")).json()
        lifecycle = await client.get("/v1/events/lifecycle", params={"limit": 1000})
    assert by_message([event for event in events if event["mode"] == "messages"]) == [
        ("/do/1/outer/do", "/do/1/outer/do/0/child", "one two"),
        ("/do/1/outer/do/1/inner/do", "/do/1/outer/do/1/inner/do/0/deep", "one two"),
    ]
    # The channel exists, but only the separately authorized state read shows it.
    assert state["items"][0]["channels"] == {"hidden_items": ["private-seed", "first"]}
    assert [event["data"]["status"] for event in events if event["mode"] == "tools"] == [
        "started",
        "completed",
    ]
    for private in (
        "private-query",
        "private-seed",
        "hidden_items",
        "checkpoint_ns",
        "thread_id",
        "langgraph",
    ):
        assert private not in response.text
    # Lifecycle events report the same tasks in the same order, and never model text.
    assert lifecycle.status_code == 200, lifecycle.text
    reported = [event["data"] for event in lifecycle.json()]
    names = {"TaskStarted": "started", "TaskCompleted": "completed"}
    assert [
        (item["task_reference"], names[item["event_type"]])
        for item in reported
        if item["event_type"] in names
    ] == [
        (event["task_reference"], event["data"]["status"])
        for event in events
        if event["mode"] == "tasks"
    ]
    assert not any(
        text in lifecycle.text for text in ("one ", "two", "native-observation", "search_knowledge")
    )
    assert len(model.calls) == 3


@pytest.mark.asyncio
@ALL_MODES
async def test_every_mode_together_never_waits_for_a_reader(stream_runtime):  # noqa: F811
    services, _ = stream_runtime
    allow_tools(services)
    gate = asyncio.Event()
    services.model = model = ToolModel(gate=gate)
    running = asyncio.create_task(invoke(stream_runtime, plan=every_mode_plan()))
    registry = services.native_streams
    try:
        async with asyncio.timeout(30):
            while not (registry._entries and model.calls):
                await asyncio.sleep(0.01)
            [entry] = registry._entries.values()
            backlog, subscription = entry.log.subscribe()
    finally:
        gate.set()
    # This reader takes nothing while the workflow runs, and its queue holds one event.
    owner, _ = await running
    assert services.invocations.get(owner.invocation_id).output == {"done": True}
    assert len(model.calls) == 3
    with pytest.raises(BufferError, match="overflow"):
        while True:
            await subscription.receive(timeout=30)
    # The log is complete, so the reader continues from the last event that it has.
    async with client_for(stream_runtime) as client:
        _, rest = await observed(
            client, owner, "all", headers={"Last-Event-ID": backlog[-1].event_id}
        )
    seen = [json.loads(frame.payload) for frame in backlog] + rest
    assert [(e["mode"], e["scope"], e["task_reference"]) for e in seen] == every_mode_order()


@pytest.mark.asyncio
@ALL_MODES
async def test_every_mode_together_continues_after_a_wait(stream_runtime):  # noqa: F811
    services, engine = stream_runtime
    allow_tools(services)
    services.model = model = ToolModel()
    owner, plan = await invoke(stream_runtime, plan=every_mode_plan(waiting=True))
    async with client_for(stream_runtime) as client:
        _, before = await observed(client, owner, "all")
        with authority_scope(authority(services, "alice")):
            resumed = await engine.resume(owner, {}, plan)
        assert resumed.status == "completed", resumed.error
        _, after = await observed(client, owner, "all", headers={"Last-Event-ID": before[-1]["id"]})
        _, everything = await observed(client, owner, "all")
    assert everything == before + after
    assert {event["mode"] for event in before} == set(MODES)
    # Nothing that finished before the wait is reported as done again.
    done = [e["task_reference"] for e in after if e["mode"] in {"updates", "subgraphs", "custom"}]
    assert done == ["/do/2/pause", "/do/3/last"]
    assert not [event for event in after if event["mode"] in {"messages", "tools"}]
    assert len(model.calls) == 3


def test_message_projection_rejects_foreign_native_payloads():
    from langchain_core.messages import AIMessage, AIMessageChunk
    from open_workflow_agent_langgraph.native_messages import project_message

    metadata = {"langgraph_node": "task_x"}
    chunk = AIMessageChunk(content="text", id="a" * 32, additional_kwargs={"owa_index": 0})
    assert project_message((chunk, metadata)) == (
        "task_x",
        {"message": "a" * 32, "index": 0, "text": "text"},
    )
    for payload in (
        chunk,
        (chunk,),
        (chunk, {}),
        (chunk, {"langgraph_node": 1}),
        (AIMessage(content="text", id="a" * 32), metadata),
        (AIMessageChunk(content="text", id="a" * 32), metadata),
        (
            AIMessageChunk(content="", additional_kwargs={"owa_index": 0, "tool_calls": []}),
            metadata,
        ),
    ):
        with pytest.raises(ValueError, match="unsupported native message"):
            project_message(payload)
