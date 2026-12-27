"""One process of ``test_proposed_schedule_tests.py``."""

import asyncio
import importlib
import json
import sys
import time
from pathlib import Path

DIRECTORY, ENGINE, PROCESS = Path(sys.argv[1]), sys.argv[2], json.loads(sys.argv[3])
MACHINE = time.time
BEGUN = []


def clock():
    """The time of the test. It stands still until the process is ready."""
    return PROCESS["start"] + PROCESS["from"] + (MACHINE() - BEGUN[0] if BEGUN else 0)


time.time = clock  # Core must never see another one.

from open_workflow_agent.catalog import FakeModel  # noqa: E402
from open_workflow_agent.config import RuntimeConfig  # noqa: E402
from open_workflow_agent.scheduling import WorkflowScheduler  # noqa: E402
from open_workflow_agent.services import RuntimeServices  # noqa: E402
from open_workflow_agent.workflow import compile_workflow  # noqa: E402

ENGINES = {
    "adk": ("open_workflow_agent_adk", "AdkWorkflowEngine"),
    "langgraph": ("open_workflow_agent_langgraph", "LangGraphWorkflowEngine"),
}


def say(line):
    print(json.dumps(line), flush=True)


async def run(directory, name, process):
    case = json.loads((directory / "case.json").read_text(encoding="utf-8"))

    async def answer(prompt):
        say({"call": prompt["ask"], "at": clock() - process["start"]})
        return {"answer": prompt["ask"]}

    services = RuntimeServices(RuntimeConfig(), model=FakeModel(answer), database_root=directory)
    module, engine_type = ENGINES[name]
    engine = getattr(importlib.import_module(module), engine_type)()
    await engine.initialize(services)
    engine._execution_ownership_seconds = 5  # How long a killed process keeps a workflow.
    scheduler = WorkflowScheduler(services, engine)
    if process["create"]:
        document = {"dsl": "1.0.3", "namespace": "tests", "name": case["id"], "version": "1.0.0"}
        services.schedules.create(
            compile_workflow({"document": document, **case["workflow"]}),
            case["input"],
            now=process["start"],
            timezone=case.get("timezone", "UTC"),
        )

    def stop(*_arguments, **_options):
        say({"stopped": True})
        time.sleep(600)

    if process.get("kill") == "due":
        services.schedules.bind_invocation = stop
    if process.get("kill") == "created":
        engine.dispatch_scheduled = stop
    # With "late" the clock went on while no process was there.
    BEGUN.append(process.get("late") or MACHINE())
    say({"ready": True, "begun": BEGUN[0]})

    async def publish():
        for at, kind, number in case.get("events", []):
            if at < process["from"] or at > process["from"] + 50:
                continue
            await asyncio.sleep(max(0, process["start"] + at - clock()))
            event = {"specversion": "1.0", "source": "urn:tests", "type": kind, "id": str(number)}
            event |= {"time": "2026-01-01T00:00:00Z", "data": {"n": number}}
            await services.event_bus.publish(event, default_source="urn:tests")

    await scheduler.start()
    publishing = asyncio.create_task(publish())
    await asyncio.to_thread(sys.stdin.readline)
    await publishing
    for (schedule,) in services.schedules.connection.execute(
        "SELECT schedule_id FROM schedules"
    ).fetchall():
        await scheduler.cancel(schedule)
    await asyncio.sleep(0.5)
    rows = services.schedules.connection.execute(
        "SELECT invocation_id FROM schedule_slots ORDER BY nominal_at, slot_key"
    ).fetchall()
    say({"runs": [services.invocations.get(run).status for (run,) in rows]})
    await scheduler.stop()
    await engine.shutdown()
    services.close()


if __name__ == "__main__":
    asyncio.run(run(DIRECTORY, ENGINE, PROCESS))
