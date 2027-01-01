"""Proposed tests of the feature tracker that ADK, LangGraph Python and Node all run.

``tests/fixtures/proposed-tests.json`` holds the cases, each under the ID of the proposed test it
belongs to. ``engines/langgraph-js/test/proposed-tests.test.ts`` runs the same cases.

``history`` lists the tasks in the order in which they start (``+``), complete (``-``) and fault
(``!``). Only the order inside each branch of a ``fork`` is fixed; ``completes`` names the tasks
whose order across branches the case is about. ``waits`` holds the least and most seconds between
a failure and the next attempt. ``server`` holds the answers of an HTTP server and ``requests`` what
it is asked; see ``scripted_http_server.http_case``. ``workflows`` holds the workflows that ``run``
can start; ``history`` leaves out their tasks, and every ID in a result is ``@invocation``.
``within`` holds the seconds after which a run that was not stopped fails the test. An empty
``history`` means that the workflow is refused before any task starts. ``operations`` numbers the
idempotency keys of the requests in the order in which they first appear. ``extensions`` holds the
native extensions that the workflow requires, and ``unsupported`` the error of the engines without
them. An engine whose SDK is not installed has none of them. ``received`` holds the events that
arrive before the workflow starts. ``refused`` holds only the code of the refusal, because
engines word some of them differently. ``functions`` holds the documents of the catalog
``trusted`` by their address. Their calls reach only the ``server`` of the case.
"""

import asyncio
import json
import os
import re
from datetime import datetime
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import OwaError
from open_workflow_agent.services import RuntimeServices
from resolved_documents import compile_case
from scripted_http_server import http_case

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/proposed-tests.json").read_text(
        encoding="utf-8"
    )
)
MARKS = {"started": "+", "completed": "-", "faulted": "!"}
INVOCATION = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
LATE = 3.0  # Seconds that a busy machine may add to a wait.


def without_ids(value):
    return json.loads(INVOCATION.sub("@invocation", json.dumps(value)))


def by_branch(history):
    """Group the events by the innermost fork branch they belong to."""
    groups = {}
    for event in history:
        branch = re.match(r".(.*/fork/branches/\d+)?", event).group(1)
        groups.setdefault(branch, []).append(event)
    return groups


def check_waits(waits, events):
    failed = [time for time, event in events if event[0] == "!"]
    retried = [time for time, event in events if event[0] == "+"][1:]
    assert len(retried) == len(waits)
    for (least, most), failure, retry in zip(waits, failed, retried, strict=False):
        assert least <= retry - failure <= most + LATE


@pytest.mark.asyncio
@pytest.mark.parametrize("name,engine_type", engine_cases())
@pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['test']}-{case['id']}")
async def test_proposed_tests_run_alike_on_every_engine(tmp_path, case, name, engine_type):
    script = case.get("model", {})
    # The model takes its answers out of the list, and other engines run the same case.
    model = FakeModel(list(script.get("responses", ())), failures=script.get("failures", 0))
    services = RuntimeServices(RuntimeConfig(), model=model, database_root=tmp_path)
    engine = engine_type()
    native = engine.native
    available = native.task_nodes_available if name == "langgraph" else native.available
    if os.getenv("OWA_TEST_REQUIRED_ENGINE") == name:
        assert available, "the proposed tests must run on the engine's own SDK"
    await engine.initialize(services)
    try:
        for workflow in case.get("workflows", []):
            services.workflow_catalog.register(workflow)
        for event in case.get("received", []):
            await services.event_bus.publish(event, default_source="urn:open-workflow-agent:api")
        with http_case(case, services, tmp_path) as (case, requests):
            required = [
                {"name": extension, "version": "1.0.0", "required": True}
                for extension in case.get("extensions", [])
            ]
            definition = {
                "document": {
                    "dsl": "1.0.3",
                    "namespace": "tests",
                    "name": case["id"],
                    "version": "1.0.0",
                    **({"metadata": {"owa": {"nativeExtensions": required}}} if required else {}),
                },
                "do": case["tasks"],
                **case.get("workflow", {}),
            }

            async def start():
                plan = await compile_case(case, definition, services, tmp_path)
                handle = services.invocations.create(
                    engine=name,
                    session_id=None,
                    user_id=None,
                    workflow_name=plan.name,
                    workflow_version=plan.version,
                    workflow_fingerprint=plan.fingerprint,
                )
                return handle, await asyncio.wait_for(
                    engine.invoke(plan, handle, case["input"]), timeout=case.get("within", 120)
                )

            unsupported = case.get("unsupported", {})
            if unsupported and (name in unsupported["engines"] or not available):
                case = {**case, "history": [], "error": unsupported["error"]}
            if not case["history"]:
                with pytest.raises(OwaError) as refused:
                    await start()
                error = refused.value
                if "refused" in case:
                    assert error.code == case["refused"]
                else:
                    assert {
                        "code": error.code,
                        "message": error.message,
                        "details": error.details,
                    } == case["error"]
                assert not model.calls and not requests
                events = (item.as_dict()["type"] for item in services.lifecycle_events.snapshot(9))
                assert not [event for event in events if ".task." in event]
                return
            handle, result = await start()
            asked = [f"{request['method']} {request['target']}" for request in requests]
            assert asked == case.get("requests", [])
            if "operations" in case:
                keys = [request["operation"] for request in requests]
                assert [list(dict.fromkeys(keys)).index(key) for key in keys] == case["operations"]
            if "error" in case:
                assert result.status == "faulted" and without_ids(result.error) == case["error"]
            else:
                assert result.status == "completed", result.error
                assert without_ids(result.output) == case["output"]
            assert len(model.calls) == case.get("prompts", 0)
    finally:
        await engine.shutdown()
        services.close()

    lifecycle = [
        (event["type"].removeprefix("com.openworkflow.agent.lifecycle.").split("."), event)
        for event in (item.as_dict() for item in services.lifecycle_events.snapshot(1000))
        if event["data"].get("invocation_id") == handle.invocation_id
    ]
    ending = "faulted" if "error" in case else "completed"
    states = [kind[1] for kind, _ in lifecycle if kind[0] == "workflow"]
    if "received" in case:  # How often a workflow waits for an event is up to the engine.
        states = [state for state in states if state not in ("waiting", "resumed")]
    assert states == ["started", ending]
    assert lifecycle[0][0][0] == lifecycle[-1][0][0] == "workflow"
    events = [
        (
            datetime.fromisoformat(event["time"]).timestamp(),
            MARKS[kind[1]] + event["data"]["task_reference"],
        )
        for kind, event in lifecycle
        if kind[0] == "task" and kind[1] in MARKS
    ]
    history = [event for _, event in events]
    assert by_branch(history) == by_branch(case["history"])
    if "completes" in case:
        order = [f"-{reference}" for reference in case["completes"]]
        assert [event for event in history if event in order] == order
        assert history.index(order[-1]) < history.index("-" + order[-1].rpartition("/fork/")[0][1:])
    if "waits" in case:
        check_waits(case["waits"], [item for item in events if item[1].endswith("/try/0/call")])
