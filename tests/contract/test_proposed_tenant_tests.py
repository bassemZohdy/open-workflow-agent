"""Proposed test T20: events of one tenant never reach the workflows of another one.

``tests/fixtures/proposed-tenant-tests.json`` holds the cases, and
``engines/langgraph-js/test/proposed-tenant-tests.test.ts`` runs them too. The ``runs`` start one
after another and wait. The runtime then gets the ``events``, stops, starts again on the same
storage, and gets the events of ``later``. ``first`` and ``last`` say what each run has given by
then, or null while it still waits. ``owner`` is the authenticated tenant of a run or an event.
"""

import asyncio
import json
import os
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "tests/fixtures/proposed-tenant-tests.json").read_text(encoding="utf-8"))


async def _outputs(services, invocations, expected):
    """What the runs have given, once that is ``expected`` or after a while."""
    for _ in range(200):
        await asyncio.sleep(0.05)
        handles = [services.invocations.get(one) for one in invocations]
        assert all(handle.status in ("running", "waiting", "completed") for handle in handles)
        found = [handle.output if handle.status == "completed" else None for handle in handles]
        if found == expected:
            break
    # Whatever an event reached by mistake would have ended by now.
    await asyncio.sleep(0.5)
    handles = [services.invocations.get(one) for one in invocations]
    return [handle.output if handle.status == "completed" else None for handle in handles]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name,engine_type", [case for case in engine_cases() if case[0] in ("adk", "langgraph")]
)
@pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['test']}-{case['id']}")
async def test_events_stay_with_their_tenant(tmp_path, case, name, engine_type):
    native = engine_type().native
    if not (native.available if name == "adk" else native.task_nodes_available):
        assert os.getenv("OWA_TEST_REQUIRED_ENGINE") != name
        pytest.skip("only the engine's own SDK continues a workflow after a restart")
    document = {"dsl": "1.0.3", "namespace": "tests", "name": case["id"], "version": "1.0.0"}
    plan = compile_workflow({"document": document, **case["workflow"]})
    invocations = []
    running = []
    for events, expected in (("events", "first"), ("later", "last")):
        services = RuntimeServices(RuntimeConfig(), database_root=tmp_path)
        engine = engine_type()
        for workflow in case.get("workflows", []):
            services.workflow_catalog.register(workflow)
        await engine.initialize(services)
        try:
            again = [services.invocations.get(one) for one in invocations]
            for run in [] if again else case["runs"]:
                handle = services.invocations.create(
                    engine=name,
                    session_id=None,
                    user_id=None,
                    workflow_name=plan.name,
                    workflow_version=plan.version,
                    workflow_fingerprint=plan.fingerprint,
                    owner_principal=run.get("owner", "anonymous"),
                )
                invocations.append(handle.invocation_id)
                running.append(asyncio.create_task(engine.invoke(plan, handle, run["input"])))
                while services.invocations.get(handle.invocation_id).status != "waiting":
                    assert not running[-1].done(), running[-1]
                    await asyncio.sleep(0.02)
            for handle in again:
                if handle.status == "waiting":
                    running.append(asyncio.create_task(engine.resume(handle, None, plan)))
            for one in case[events]:
                await services.event_bus.publish_scoped(
                    one["event"], default_source="urn:tests", scope=one.get("owner", "anonymous")
                )
            assert await _outputs(services, invocations, case[expected]) == case[expected]
        finally:
            await engine.shutdown()
            await asyncio.gather(*running, return_exceptions=True)
            services.close()
