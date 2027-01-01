"""Rows ``P-AS…`` of the feature tracker: a field of the official schema has its effect.

Each row of ``tests/fixtures/proposed-field-tests.json`` holds a workflow with a value for one
field and its outcome. With ``other`` instead, or without the field if ``other`` has no value, the
outcome is a different one, so the field is not ignored. With an ``invalid`` value, or without a
required field, the schema refuses the workflow. ``workflows`` holds what ``run`` can start.
``received`` holds the events that arrive before each run, and emitted events reach listeners too.
``functions`` and ``schemas`` hold documents by their address; see ``resolved_documents``.
``engines/langgraph-js/test/proposed-tests.test.ts`` runs the same rows.
"""

import asyncio
import copy
import json
import os
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import OwaError, WorkflowSchemaError
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow
from resolved_documents import compile_case
from scripted_http_server import http_case

ROOT = Path(__file__).resolve().parents[2]
ROWS = json.loads((ROOT / "tests/fixtures/proposed-field-tests.json").read_text(encoding="utf-8"))


def parent(document, pointer):
    *path, last = pointer.split("/")[1:]
    for part in path:
        document = document[int(part) if isinstance(document, list) else part]
    return document, int(last) if isinstance(document, list) else last


def changed(row, change):
    workflow = copy.deepcopy(row["workflow"])
    node, key = parent(workflow, row["at"])
    if "value" in change:
        node[key] = change["value"]
    else:
        del node[key]
    return workflow


def definition(row, workflow):
    document = {"dsl": "1.0.3", "namespace": "tests", "name": row["id"].lower(), "version": "1.0.0"}
    return {"document": document, **workflow}


async def check(row, variants, tmp_path, engine_type, name):
    services = RuntimeServices(RuntimeConfig(), model=FakeModel(), database_root=tmp_path)
    engine = engine_type()
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        available = engine.native.available if name == "adk" else engine.native.task_nodes_available
        assert available, "the proposed tests must run on the engine's own SDK"
    await engine.initialize(services)
    try:
        for workflow in row.get("workflows", []):
            services.workflow_catalog.register(workflow)
        for event in row.get("received", []):
            await services.event_bus.publish(event, default_source="urn:open-workflow-agent:api")
        with http_case(row, services, tmp_path) as (row, _):
            for variant in variants:
                other = variant == "other"
                workflow = changed(row, row["other"]) if other else row["workflow"]
                expected = row["other"]["expected"] if other else row["expected"]
                assert await outcome(row, workflow, services, engine, name, tmp_path) == expected
    finally:
        await engine.shutdown()
        services.close()


async def outcome(row, workflow, services, engine, name, tmp_path):
    model = services.model
    script = row.get("model", {})
    model.response = copy.deepcopy(script.get("responses"))
    model.failures = script.get("failures", 0)
    try:
        plan = await compile_case(row, definition(row, workflow), services, tmp_path)
    except OwaError as error:
        return {"refused": error.code}
    # The plan keeps the definition as it was written.
    assert plan.source == definition(row, workflow)
    handle = services.invocations.create(
        engine=name,
        session_id=None,
        user_id=None,
        workflow_name=plan.name,
        workflow_version=plan.version,
        workflow_fingerprint=plan.fingerprint,
    )
    async with asyncio.timeout(30):
        result = await engine.invoke(plan, handle, row["input"])
        # The engine stores a run that waits and continues it later.
        while result.status not in {"completed", "faulted"}:
            await asyncio.sleep(0.01)
            result = services.invocations.get(handle.invocation_id)
    if result.status == "completed":
        return {"output": result.output}
    return {"error": result.error}


@pytest.mark.asyncio
@pytest.mark.parametrize("name,engine_type", engine_cases())
@pytest.mark.parametrize("row", ROWS, ids=lambda row: row["id"])
async def test_field_has_its_effect_and_wrong_values_are_refused(tmp_path, row, name, engine_type):
    for change in row["invalid"]:
        with pytest.raises(WorkflowSchemaError):
            compile_workflow(definition(row, changed(row, change)))

    assert row["expected"] != row["other"]["expected"]
    # Both runs share a server, but must not get each other's events.
    parts = [["own"], ["other"]] if "received" in row else [["own", "other"]]
    for variants in parts:
        (tmp_path / variants[0]).mkdir()
        await check(row, variants, tmp_path / variants[0], engine_type, name)


def test_rows_change_the_field_that_the_tracker_names():
    tracker = json.loads(
        (ROOT / "resources/compatibility/feature-tracker.json").read_text(encoding="utf-8")
    )
    names = {test["id"]: test["name"].split("Field constraint ")[-1] for test in tracker["tests"]}
    assert len({row["id"] for row in ROWS}) == len(ROWS) == 207
    for row in ROWS:
        node, key = parent(row["workflow"], row["at"])
        assert node[key] is not None
        # Some tests are about one of the values that the field can have.
        name = names[row["id"]].removesuffix(f"/enum/{node[key]}")
        assert name.endswith(f"/properties/{key}")
