"""The specification's events of runs that are cancelled, on each native engine."""

import asyncio

import pytest
from engine_cases import engine_cases
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

CONFIG = RuntimeConfig(observability={"specification_events": True})


def _workflow(task):
    document = {"dsl": "1.0.3", "namespace": "shop", "name": "order", "version": "1.0.0"}
    return {"document": document, "do": [{"t": task}]}


async def _start(tmp_path, name, engine_type, task):
    services = RuntimeServices(CONFIG, database_root=tmp_path)
    engine = engine_type()
    await engine.initialize(services)
    plan = compile_workflow(_workflow(task))
    handle = services.invocations.create(
        engine=name,
        session_id=None,
        user_id=None,
        workflow_name=plan.name,
        workflow_version=plan.version,
        workflow_fingerprint=plan.fingerprint,
    )
    return services, engine, plan, handle


def _brief(services):
    return [
        (event.type.split(".", 2)[2], event.data.get("name", event.data.get("workflow")))
        for event in services.specification_events.events
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_waiting_run_is_cancelled_after_a_restart(tmp_path, name, engine_type):
    services, engine, plan, handle = await _start(
        tmp_path, name, engine_type, {"wait": {"hours": 1}}
    )
    try:
        result = await asyncio.wait_for(engine.invoke(plan, handle, {}), timeout=60)
        assert result.status == "waiting"
    finally:
        await engine.shutdown()
        services.close()
    run = f"order-{handle.invocation_id}.shop"
    services = RuntimeServices(CONFIG, database_root=tmp_path)
    engine = engine_type()
    await engine.initialize(services)
    try:
        # The new process has never seen the definition.
        stored = services.invocations.get(handle.invocation_id)
        for _ in range(2):
            assert (await engine.cancel(stored)).status == "cancelled"
        assert _brief(services) == [("workflow.cancelled.v1", run)]
    finally:
        await engine.shutdown()
        services.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_active_run_is_cancelled(tmp_path, name, engine_type):
    task = {"listen": {"to": {"one": {"with": {"type": "never"}}}}}
    services, engine, plan, handle = await _start(tmp_path, name, engine_type, task)
    try:
        running = asyncio.create_task(engine.invoke(plan, handle, {}))
        for _ in range(600):
            if len(services.specification_events.events) == 4:
                break
            await asyncio.sleep(0.05)
        await engine.cancel(handle)
        await asyncio.wait_for(asyncio.gather(running, return_exceptions=True), timeout=30)
        kinds = [kind for kind, _ in _brief(services)]
        assert kinds == [
            "workflow.started.v1",
            "task.created.v1",
            "task.started.v1",
            "workflow.correlation-started.v1",
            "task.cancelled.v1",
            "workflow.cancelled.v1",
        ]
        run = f"order-{handle.invocation_id}.shop"
        assert {name for _, name in _brief(services)} == {run}
        assert all("error" not in event.data for event in services.specification_events.events)
    finally:
        await engine.shutdown()
        services.close()
