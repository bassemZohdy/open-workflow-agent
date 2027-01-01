"""Exit without cleanup after a durable wait and process-local observations."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "core/src"), str(ROOT / "engines/langgraph/src")]


async def run() -> None:
    from native_stream_test_support import (
        ToolModel,
        authority,
        loop_in_protected_waiting_workflow,
        loop_subgraph_waiting_workflow,
        nested_loop_subgraph_waiting_workflow,
        repeated_subgraph_waiting_workflow,
        subgraph_waiting_workflow,
        three_nested_loop_subgraph_waiting_workflow,
        tool_waiting_workflow,
        try_loop_subgraph_waiting_workflow,
        try_subgraph_waiting_workflow,
        with_messages,
        workflow,
    )
    from open_workflow_agent.catalog import FakeModel
    from open_workflow_agent.config import RuntimeConfig
    from open_workflow_agent.execution_authority import authority_scope
    from open_workflow_agent.services import RuntimeServices
    from open_workflow_agent_langgraph import LangGraphWorkflowEngine
    from open_workflow_agent_langgraph.graph import LangGraphScopeExecutor

    original = LangGraphScopeExecutor._invoke_scope_graph

    async def diagnostic(self, *args, **kwargs):
        try:
            return await original(self, *args, **kwargs)
        except Exception as exc:
            import traceback

            # Only this controlled test worker exposes underlying SDK diagnostics.
            traceback.print_exception(exc, limit=6, file=sys.stderr)
            raise

    LangGraphScopeExecutor._invoke_scope_graph = diagnostic
    request = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    config = RuntimeConfig.model_validate(request["config"])
    tools = bool(request.get("tool_stream"))
    model = ToolModel() if tools else FakeModel()
    services = RuntimeServices(config, model=model, database_root=request["root"])
    engine = LangGraphWorkflowEngine()
    await engine.initialize(services)
    await engine._timer_dispatcher.stop()
    plan = (
        subgraph_waiting_workflow()
        if request.get("subgraph_stream")
        else workflow(
            waiting=True,
            task_stream=True if request.get("task_stream") else None,
            checkpoint_stream=True if request.get("checkpoint_stream") else None,
            debug_stream=True if request.get("debug_stream") else None,
            custom_stream=bool(request.get("custom_stream")),
        )
    )
    if request.get("repeated_subgraph_stream"):
        plan = repeated_subgraph_waiting_workflow()
    elif request.get("loop_subgraph_stream"):
        plan = loop_subgraph_waiting_workflow()
    elif request.get("nested_loop_subgraph_stream"):
        plan = nested_loop_subgraph_waiting_workflow()
    elif request.get("three_nested_loop_subgraph_stream"):
        plan = three_nested_loop_subgraph_waiting_workflow()
    elif request.get("loop_in_protected_stream"):
        plan = loop_in_protected_waiting_workflow(
            shape=request["loop_in_protected_stream"],
            siblings=request.get("protected_sibling_loops", False),
        )
    elif request.get("try_loop_subgraph_stream"):
        plan = try_loop_subgraph_waiting_workflow(
            fault=request.get("catch_loop_subgraph_stream", False)
        )
    elif request.get("try_subgraph_stream"):
        plan = try_subgraph_waiting_workflow(fault=request.get("catch_subgraph_stream", False))
    elif request.get("message_stream"):
        plan = with_messages(workflow(waiting=True))
    elif tools:
        plan = tool_waiting_workflow()
    handle = services.invocations.create(
        engine="langgraph",
        session_id="same",
        user_id="same",
        owner_principal="alice",
        workflow_name=plan.name,
        workflow_version=plan.version,
        workflow_fingerprint=plan.fingerprint,
    )
    with authority_scope(authority(services, "alice")):
        result = await engine.invoke(plan, handle, {"value": "worker"})
    assert result.status == "waiting", result.error
    resumes = (
        3
        if (
            request.get("nested_loop_subgraph_stream")
            or request.get("three_nested_loop_subgraph_stream")
            or request.get("catch_loop_subgraph_stream")
        )
        else (
            2
            if request.get("loop_in_protected_stream") == "try_caught"
            else 1
            if request.get("repeated_subgraph_stream")
            or request.get("loop_subgraph_stream")
            or request.get("catch_subgraph_stream")
            or request.get("try_loop_subgraph_stream")
            or request.get("loop_in_protected_stream")
            else 0
        )
    )
    if request.get("protected_sibling_loops"):
        resumes += 2
    for _ in range(resumes):
        with authority_scope(authority(services, "alice")):
            result = await engine.resume(handle, {}, plan)
        assert result.status == "waiting", result.error
    frames, _ = services.native_streams.subscribe(handle)
    assert frames and len(services.model.calls) == resumes + 1 + tools
    with Path(sys.argv[2]).open("w", encoding="utf-8") as output:
        json.dump({"invocation_id": handle.invocation_id, "cursor": frames[-1].event_id}, output)
        output.flush()
        os.fsync(output.fileno())
    os._exit(0)


if __name__ == "__main__":
    with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
        runner.run(run())
