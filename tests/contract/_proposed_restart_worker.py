"""One process of ``test_proposed_restart_tests.py``. The first one is killed."""

import asyncio
import contextlib
import importlib
import json
import sys
import time
from pathlib import Path

from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import InvocationStateConflict
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

ENGINES = {
    "adk": ("open_workflow_agent_adk", "AdkWorkflowEngine"),
    "langgraph": ("open_workflow_agent_langgraph", "LangGraphWorkflowEngine"),
}
ENDS = ("completed", "faulted", "cancelled")


def write(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value), encoding="utf-8")
    temporary.replace(path)


async def run(directory, mode, name):
    case = json.loads((directory / "case.json").read_text(encoding="utf-8"))

    async def answer(prompt):
        with (directory / "calls.jsonl").open("a", encoding="utf-8") as calls:
            calls.write(json.dumps(prompt["ask"]) + "\n")
        if prompt.get("hold"):
            await asyncio.Event().wait()
        return {"answer": prompt["ask"]}

    services = RuntimeServices(RuntimeConfig(), model=FakeModel(answer), database_root=directory)
    module, engine_type = ENGINES[name]
    engine = getattr(importlib.import_module(module), engine_type)()
    # From here on the engine continues stored workflows by itself.
    await engine.initialize(services)
    engine._execution_ownership_seconds = 5  # How long a killed process keeps the workflow.
    document = {"dsl": "1.0.3", "namespace": "tests", "name": case["id"], "version": "1.0.0"}
    plan = compile_workflow({"document": document, **case["workflow"]})
    for workflow in case.get("workflows", []):
        services.workflow_catalog.register(workflow)
    if mode == "start":
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        ready = {"id": handle.invocation_id, "started": time.time()}
        claim = services.fork_decisions.claim

        def claim_and_stop(*arguments, **options):
            claim(*arguments, **options)
            write(directory / "ready.json", ready)
            time.sleep(600)

        if case.get("kill") == "decision":
            services.fork_decisions.claim = claim_and_stop
        running = asyncio.create_task(engine.invoke(plan, handle, case["input"]))
        if case.get("cancel"):
            while services.invocations.get(handle.invocation_id).status != "waiting":
                await asyncio.sleep(0.05)
            assert (await engine.cancel(handle)).status == "cancelled"
            for event in case["late"]:
                await services.event_bus.publish(event, default_source="urn:tests")
        result = await running
        if "child" in case:
            assert (result.status, result.output) == ("completed", case["output"]), result
            query = "SELECT invocation_id FROM invocations WHERE invocation_id != ?"
            while (
                not (
                    children := services.invocations.connection.execute(
                        query, (handle.invocation_id,)
                    ).fetchall()
                )
                or services.invocations.get(children[0][0]).status != "waiting"
            ):
                await asyncio.sleep(0.05)
            child = services.invocations.get(children[0][0])
            assert len(children) == 1 and child.parent_invocation_id == handle.invocation_id
            assert child.parent_task_reference == "/do/0/c"
            ready["id"] = child.invocation_id
        else:
            assert result.status == ("cancelled" if case.get("cancel") else "waiting"), result
        write(directory / "ready.json", ready)
        await asyncio.Event().wait()
    invocation = json.loads((directory / "ready.json").read_text(encoding="utf-8"))["id"]
    while (handle := services.invocations.get(invocation)).status not in ENDS:
        await asyncio.sleep(0.05)
        if handle.status == "running" and case.get("kill"):
            # Only a waiting workflow continues by itself.
            with contextlib.suppress(InvocationStateConflict):
                await engine.resume(handle, None, plan)
    ended = time.time()
    await asyncio.sleep(0.5)  # Whatever would run once more has started by now.
    outcome = {"output": handle.output} if handle.status == "completed" else {"error": handle.error}
    events = [item.type.split(".")[-3:-1] for item in services.lifecycle_events.snapshot(1000)]
    endings = [state for kind, state in events if kind == "workflow" and state in ENDS]
    write(directory / f"{mode}.json", {**outcome, "ended": ended, "endings": endings})
    await engine.shutdown()
    services.close()


if __name__ == "__main__":
    asyncio.run(run(Path(sys.argv[1]), sys.argv[2], sys.argv[3]))
