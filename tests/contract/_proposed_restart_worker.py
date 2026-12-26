"""One process of ``test_proposed_restart_tests.py``. The first one is killed while it waits."""

import asyncio
import importlib
import json
import sys
import time
from pathlib import Path

from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

ENGINES = {
    "adk": ("open_workflow_agent_adk", "AdkWorkflowEngine"),
    "langgraph": ("open_workflow_agent_langgraph", "LangGraphWorkflowEngine"),
}


def write(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value), encoding="utf-8")
    temporary.replace(path)


async def run(directory, mode, name):
    case = json.loads((directory / "case.json").read_text(encoding="utf-8"))

    def answer(prompt):
        with (directory / "calls.jsonl").open("a", encoding="utf-8") as calls:
            calls.write(json.dumps(prompt["ask"]) + "\n")
        return {"answer": prompt["ask"]}

    services = RuntimeServices(RuntimeConfig(), model=FakeModel(answer), database_root=directory)
    module, engine_type = ENGINES[name]
    engine = getattr(importlib.import_module(module), engine_type)()
    # From here on the engine continues stored workflows by itself.
    await engine.initialize(services)
    if mode == "start":
        document = {"dsl": "1.0.3", "namespace": "tests", "name": case["id"], "version": "1.0.0"}
        plan = compile_workflow({"document": document, **case["workflow"]})
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        started = time.time()
        result = await engine.invoke(plan, handle, case["input"])
        assert result.status == "waiting", result
        write(directory / "waiting.json", {"id": handle.invocation_id, "started": started})
        await asyncio.Event().wait()
    invocation = json.loads((directory / "waiting.json").read_text(encoding="utf-8"))["id"]
    while (handle := services.invocations.get(invocation)).status not in ("completed", "faulted"):
        await asyncio.sleep(0.05)
    ended = time.time()
    await asyncio.sleep(0.5)  # Whatever would run once more has started by now.
    outcome = {"output": handle.output} if handle.status == "completed" else {"error": handle.error}
    events = [item.type.split(".")[-3:-1] for item in services.lifecycle_events.snapshot(1000)]
    endings = [
        state for kind, state in events if kind == "workflow" and state in ("completed", "faulted")
    ]
    write(directory / f"{mode}.json", {**outcome, "ended": ended, "endings": endings})
    await engine.shutdown()
    services.close()


if __name__ == "__main__":
    asyncio.run(run(Path(sys.argv[1]), sys.argv[2], sys.argv[3]))
