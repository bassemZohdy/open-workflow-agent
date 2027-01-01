"""One process of ``test_proposed_identity_tests.py``. The first one is killed."""

import asyncio
import importlib
import json
import sys
from pathlib import Path

from _proposed_restart_worker import ENDS, ENGINES, write
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.protocols import HttpClient, ProtocolServices
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow


def identities(services):
    rows = services.invocations.connection.execute("SELECT invocation_id FROM invocations")
    handles = [services.invocations.get(row[0]) for row in rows.fetchall()]
    return {
        handle.invocation_id: {
            "session": handle.session_id,
            "fingerprint": handle.workflow_fingerprint,
            "parent": handle.parent_invocation_id,
            "task": handle.parent_task_reference,
            "native": handle.engine_execution_reference,
        }
        for handle in handles
    }


async def run(directory, mode, name):
    case = json.loads((directory / "case.json").read_text(encoding="utf-8"))
    services = RuntimeServices(RuntimeConfig(), model=FakeModel(), database_root=directory)
    services.protocols = ProtocolServices(HttpClient(allowed_hosts={"127.0.0.1"}))
    module, engine_type = ENGINES[name]
    engine = getattr(importlib.import_module(module), engine_type)()
    for workflow in case["workflows"]:
        services.workflow_catalog.register(workflow)
    # From here on the engine continues stored workflows by itself.
    await engine.initialize(services)
    engine._execution_ownership_seconds = 5  # How long a killed process keeps the workflow.
    document = {"dsl": "1.0.3", "namespace": "tests", "name": case["id"], "version": "1.0.0"}
    plan = compile_workflow({"document": document, **case["workflow"]})
    if mode == "start":
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        result = await engine.invoke(plan, handle, case["input"])
        assert result.status == "waiting", result
        ready = {"id": handle.invocation_id, "identities": identities(services)}
        write(directory / "ready.json", ready)
        await asyncio.Event().wait()
    invocation = json.loads((directory / "ready.json").read_text(encoding="utf-8"))["id"]
    while (handle := services.invocations.get(invocation)).status not in ENDS:
        await asyncio.sleep(0.05)
    outcome = {"status": handle.status, "output": handle.output, "error": handle.error}
    write(directory / "ended.json", {**outcome, "identities": identities(services)})
    await engine.shutdown()
    services.close()


if __name__ == "__main__":
    asyncio.run(run(Path(sys.argv[1]), sys.argv[2], sys.argv[3]))
