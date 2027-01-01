"""What all engines tell about runs: fingerprints, who started whom, and lifecycle events."""

import asyncio
import hashlib
import json
import os
from dataclasses import fields
from datetime import datetime
from pathlib import Path

import httpx
import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FunctionCatalog
from open_workflow_agent.config import ExternalCatalogConfig, RuntimeConfig
from open_workflow_agent.external_catalog import ExternalCatalogResolver
from open_workflow_agent.persistence import ExecutionHandle
from open_workflow_agent.protocols import HttpClient
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import (
    compile_workflow,
    generate_default_workflow,
    load_workflow_text,
    resolve_and_compile_workflow,
)

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/invocation-identity.json").read_text(
        encoding="utf-8"
    )
)
# What only one engine has, or what names a run of the engine itself.
PRIVATE = {"engine", "engine_execution_reference", "owner_principal", "output", "error", "status"}


def _resolver(schemas, functions):
    raw = {uri: text.encode() for uri, text in {**schemas, **functions}.items()}

    async def respond(request):
        return httpx.Response(200, content=raw[str(request.url)])

    policy = ExternalCatalogConfig(
        allowed_hosts=["s.test"],
        allowed_endpoints=list(raw),
        integrity_pins={uri: hashlib.sha256(body).hexdigest() for uri, body in raw.items()},
    )
    http = HttpClient(transport=httpx.MockTransport(respond))
    trusted = {"trusted": ExternalCatalogConfig(allowed_hosts=["s.test"])}
    return ExternalCatalogResolver(trusted, resource_policies={"schemas": policy}, http=http)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES["fingerprints"], ids=lambda case: case["id"])
async def test_fingerprint(case):
    definition = (
        load_workflow_text(case["workflow"]) if "workflow" in case else generate_default_workflow()
    )
    if "schemas" in case or "functions" in case:
        resolver = _resolver(case.get("schemas", {}), case.get("functions", {}))
        plan = await resolve_and_compile_workflow(
            definition,
            resolver=resolver,
            catalog=FunctionCatalog(),
            trusted_catalogs=resolver.policies,
        )
    else:
        plan = compile_workflow(definition)
    assert plan.fingerprint == case["fingerprint"]


async def _run(case, tmp_path, name, engine_type):
    """The result, the identities in order, and the lifecycle events in both forms."""
    config = RuntimeConfig(observability={"specification_events": True})
    services = RuntimeServices(config, database_root=tmp_path)
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "selected identity fixture SDK must be actual native execution"
    await engine.initialize(services)
    try:
        for workflow in case.get("workflows", []):
            services.workflow_catalog.register(workflow)
        for type_ in case.get("received", []):
            await services.event_bus.publish({"type": type_}, default_source="urn:tests")
        plan = compile_workflow(case["workflow"])
        handle = services.invocations.create(
            engine=name,
            session_id=case.get("session"),
            user_id=case.get("user"),
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        result = await asyncio.wait_for(engine.invoke(plan, handle, {}), timeout=60)
        for _ in range(600):
            rows = services.invocations.connection.execute(
                "SELECT invocation_id FROM invocations ORDER BY rowid"
            ).fetchall()
            handles = [services.invocations.get(row[0]) for row in rows]
            if all(handle.status in {"completed", "faulted"} for handle in handles):
                break
            await asyncio.sleep(0.05)
        events = [event.to_cloud_event() for event in services.events.events]
        assert [event.id for event in events] == [
            event.id for event in services.lifecycle_events.events
        ]
        return result, handles, events, services.specification_events.snapshot(1000)
    finally:
        await engine.shutdown()
        services.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES["invocations"], ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_invocations(tmp_path, case, name, engine_type):
    result, handles, _, _ = await _run(case, tmp_path, name, engine_type)
    public = [item.name for item in fields(ExecutionHandle) if item.init]
    places = {handle.invocation_id: index for index, handle in enumerate(handles)}
    given = case.get("session")
    sessions = [handle.session_id for handle in handles]
    assert len({*sessions, *places}) == 2 * len(handles)
    found = [
        {
            **{key: getattr(handle, key) for key in public if key not in PRIVATE},
            "invocation_id": places[handle.invocation_id],
            "session_id": handle.session_id if handle.session_id == given else None,
            "parent_invocation_id": places.get(handle.parent_invocation_id),
        }
        for handle in handles
    ]
    assert found == case["invocations"]
    assert result.invocation_id == handles[0].invocation_id
    if result.status == "completed" and "id" in result.output:
        assert places[result.output["id"]] == case["output_id"]


COMMON = {
    *(f"Workflow{end}" for end in ("Waiting", "Resumed")),
    *(
        f"{kind}{end}"
        for kind in ("Workflow", "Task")
        for end in ("Started", "Completed", "Faulted", "Cancelled")
    ),
    "TaskWaiting",
    "TaskRetried",
}
# Core also tells how far a task is, and which action on the outside belongs to it.
ONLY_CORE = {"progress", "operation_id"}


def _shared_events(events):
    places = {}
    found = []
    for event in events:
        data = {key: value for key, value in event.data.items() if key not in ONLY_CORE}
        if data["event_type"] not in COMMON:
            continue
        assert event.subject == data["invocation_id"]
        # A listener's event has the ID of the event that it took.
        assert data.pop("event_id") == event.id
        assert data.pop("session_id")
        data.pop("engine")
        ended = data["status"] in {"completed", "faulted", "cancelled"}
        assert (data.pop("duration", None) is not None) == ended
        data["invocation_id"] = places.setdefault(data["invocation_id"], len(places))
        if "parent_invocation_id" in data:
            data["parent_invocation_id"] = places[data["parent_invocation_id"]]
        found.append({"type": event.type, "data": data})
    return found


def _specified_events(events):
    """Without times, and with a number for the ID of each run."""
    places = {}
    found = []
    for event in events:
        value = event.as_dict()
        assert set(value) == {
            *("specversion", "id", "source", "type", "subject", "time", "datacontenttype", "data")
        }
        data = dict(value["data"])
        (moment,) = (key for key in data if key.endswith("At"))
        assert data.pop(moment) == value["time"]
        assert datetime.fromisoformat(value["time"]).tzinfo is not None
        place = places.setdefault(value["subject"], len(places))
        run = "name" if ".workflow." in value["type"] else "workflow"
        assert value["subject"] in data[run]
        data[run] = data[run].replace(value["subject"], f"#{place}")
        found.append({"type": value["type"], "time": moment, "data": data})
    assert len({event.id for event in events}) == len(events)
    return found


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES["events"], ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_lifecycle_events(tmp_path, case, name, engine_type):
    _, _, events, specified = await _run(case, tmp_path, name, engine_type)
    _assert_same(_shared_events(events), case["events"], case)
    _assert_same(_specified_events(specified), case["specification"], case)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES["specification"], ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_specification_events(tmp_path, case, name, engine_type):
    """Cases whose common events differ between the engines, but not these."""
    specified = (await _run(case, tmp_path, name, engine_type))[3]
    _assert_same(_specified_events(specified), case["events"], case)


def _assert_same(found, expected, case):
    if case.get("unordered"):
        found, expected = (sorted(items, key=json.dumps) for items in (found, expected))
    assert found == expected
