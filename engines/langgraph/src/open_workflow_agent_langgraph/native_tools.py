"""Report common tool calls through the pinned SDK's native tools stream."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from langchain_core.runnables.config import get_async_callback_manager_for_config
from langgraph.errors import GraphInterrupt
from open_workflow_agent.native_streams import NativeStreamLog
from open_workflow_agent.tool_calls import ToolCallOutcome

_STATUS = {"tool-started": "started", "tool-finished": "completed", "tool-error": "faulted"}
_VALUE = {"tool-started": "tool_name", "tool-finished": "output", "tool-error": "message"}


class NativeToolObserver:
    """Drive one node's SDK tool callbacks with the public tool name only.

    No argument, result, exception or model request enters a callback. Unlike
    the messages stream, a native tools event does not name its node, so the
    private call identifier carries it until the event is projected.
    """

    def __init__(self, log: NativeStreamLog, config: Mapping[str, Any]) -> None:
        self._log = log
        self._config = dict(config)
        self._node = self._config["metadata"]["langgraph_node"]
        self._runs: dict[str, tuple[Any, str]] = {}

    @property
    def available(self) -> bool:
        return self._log.available

    async def start(self, call: str, tool: str) -> None:
        manager = get_async_callback_manager_for_config(self._config)  # type: ignore[arg-type]
        run = await manager.on_tool_start(
            {"name": tool}, "", run_id=UUID(call), tool_call_id=f"{self._node}:{call}"
        )
        self._runs[call] = (run, tool)

    async def end(self, call: str, outcome: ToolCallOutcome) -> None:
        run, tool = self._runs.pop(call)
        if outcome == "completed":
            await run.on_tool_end(tool)
        elif outcome == "faulted":
            await run.on_tool_error(RuntimeError(tool))
        else:
            # The SDK releases a paused call without reporting a failure.
            await run.on_tool_error(GraphInterrupt())

    def fail(self) -> None:
        self._log.fail("projection_failure")


def project_tool_call(payload: Any) -> tuple[str, dict[str, Any]]:
    """Return the private node name and public data of one native tools event."""
    event = payload.get("event") if isinstance(payload, dict) else None
    if (
        not isinstance(event, str)
        or event not in _STATUS
        or set(payload) != {"event", "tool_call_id", _VALUE[event]}
        or not isinstance(payload["tool_call_id"], str)
    ):
        raise ValueError("unsupported native tool projection")
    node, separator, call = payload["tool_call_id"].rpartition(":")
    if not separator or not node:
        raise ValueError("unsupported native tool projection")
    return node, {"call": call, "tool": payload[_VALUE[event]], "status": _STATUS[event]}
