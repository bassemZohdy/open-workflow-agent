"""Tool-call observation never changes what the common tool boundary does."""

from __future__ import annotations

import asyncio

import pytest
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import ConfigurationError, ToolError
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.tool_calls import observe_tool_call, tool_call_observer


class Observer:
    def __init__(self, *, fail_on=None):
        self.available = True
        self.fail_on = fail_on
        self.seen = []
        self.failed = 0

    async def start(self, call, tool):
        if self.fail_on == "start":
            raise RuntimeError("controlled")
        self.seen.append((call, tool))

    async def end(self, call, outcome):
        if self.fail_on == "end":
            raise RuntimeError("controlled")
        self.seen.append((call, outcome))

    def fail(self):
        self.failed += 1
        self.available = False
        if self.fail_on:
            raise RuntimeError("controlled")


class Suspension(BaseException):
    """A wait leaves a tool like the runtime's own suspensions do."""


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error,outcome",
    [
        (None, "completed"),
        (ToolError("controlled"), "faulted"),
        (asyncio.CancelledError(), "interrupted"),
        (Suspension(), "interrupted"),
    ],
)
async def test_each_call_ends_once_and_keeps_its_error(error, outcome):
    observer = Observer()

    async def call():
        async with observe_tool_call("lookup"):
            if error is not None:
                raise error

    with tool_call_observer(observer):
        if error is None:
            await call()
        else:
            with pytest.raises(type(error)) as caught:
                await call()
            assert caught.value is error
    [(first, tool), (second, ended)] = observer.seen
    assert first == second and len(first) == 32
    assert (tool, ended) == ("lookup", outcome)


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_on", ["start", "end"])
async def test_failed_observer_ends_observation_only(fail_on):
    observer = Observer(fail_on=fail_on)
    done = []
    with tool_call_observer(observer):
        for index in range(2):
            async with observe_tool_call("lookup"):
                done.append(index)
    assert done == [0, 1]
    assert observer.failed == 1
    assert len(observer.seen) == (0 if fail_on == "start" else 1)


@pytest.mark.asyncio
async def test_inner_selection_hides_an_enclosing_observer():
    observer = Observer()
    with tool_call_observer(observer):
        with tool_call_observer(None):
            async with observe_tool_call("lookup"):
                pass
        assert observer.seen == []
        async with observe_tool_call("lookup"):
            pass
    async with observe_tool_call("lookup"):
        pass
    assert len(observer.seen) == 2


@pytest.mark.asyncio
async def test_common_tool_boundary_reports_only_bound_and_authorized_calls(tmp_path, monkeypatch):
    services = RuntimeServices(RuntimeConfig(), database_root=tmp_path)
    observer = Observer()
    try:
        with tool_call_observer(observer):
            assert await services.invoke_agent_tool("search_knowledge", {"query": "x"}) == []
            assert [value for _, value in observer.seen] == ["search_knowledge", "completed"]
            with pytest.raises(ConfigurationError, match="not deployment-bound"):
                await services.invoke_agent_tool("name-from-the-model", {})

            async def refuse(name, payload):
                raise ToolError("controlled refusal")

            monkeypatch.setattr(services, "authorize_tool_invocation", refuse)
            with pytest.raises(ToolError, match="controlled refusal"):
                await services.invoke_agent_tool("search_knowledge", {"query": "x"})
        assert len(observer.seen) == 2
    finally:
        services.close()
