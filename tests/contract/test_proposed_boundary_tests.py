"""Proposed test T59: events and stops at every boundary between the event storage and checkpoints.

``tests/fixtures/proposed-boundary-tests.json`` holds the cases, and
``engines/langgraph-js/test/proposed-boundary-tests.test.ts`` runs them too. The workflow listens
for both ``events``. The first one comes before the run, the second one while it waits, and then
the first one again. One process is run for each write to its storage, and ``scenario`` says what
happens there. ``stop`` ends the process abruptly. ``arrive`` lets the second event come at that
moment. ``cancel`` cancels the waiting workflow before the second event comes, and ends the
process.

After that another process gets the events again and resumes the workflow. One that stopped
before its first checkpoint cannot be resumed. It is refused and has to be started again.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from engine_cases import engine_cases

ROOT = Path(__file__).resolve().parents[2]
WORKER = Path(__file__).with_name("_proposed_boundary_worker.py")
CASES = json.loads(
    (ROOT / "tests/fixtures/proposed-boundary-tests.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize(
    "name,engine_type", [case for case in engine_cases() if case[0] in ("adk", "langgraph")]
)
@pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['test']}-{case['id']}")
def test_no_event_is_lost_at_any_boundary_on_every_engine(tmp_path, case, name, engine_type):
    native = engine_type().native
    if not (native.available if name == "adk" else native.task_nodes_available):
        assert os.getenv("OWA_TEST_REQUIRED_ENGINE") != name
        pytest.skip("only the engine's own SDK continues a workflow in another process")
    (tmp_path / "case.json").write_text(json.dumps(case), encoding="utf-8")
    paths = [str(path) for path in sys.path if path and Path(path).is_dir()]
    done = subprocess.run(
        [sys.executable, str(WORKER), str(tmp_path), name],
        cwd=tmp_path,
        env={**os.environ, "PYTHONPATH": os.pathsep.join(paths)},
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=600,
        check=False,
    )
    assert done.returncode == 0, done.stderr.decode()[-4000:]
    results = json.loads((tmp_path / "results.json").read_text(encoding="utf-8"))

    assert len(results) > 20
    completed = ("completed", case["output"], None)
    cancelled = ("cancelled", None, case.get("error"))
    outcomes = [(item["status"], item["output"], item["error"]) for item in results]
    cancels = case["scenario"] == "cancel"
    wrong = {
        number: outcome
        for number, outcome in enumerate(outcomes, 1)
        if not (outcome == completed or (cancels and outcome == cancelled))
    }
    assert wrong == {}
    # The last run may have been stopped too: on a slow machine, renewing the ownership adds writes
    # before the cancellation. Only a run that nothing stopped has to end as the scenario says.
    unstopped = [
        outcome for item, outcome in zip(results, outcomes, strict=True) if item["reached"] is None
    ]
    assert unstopped
    assert all(outcome == (cancelled if cancels else completed) for outcome in unstopped)
    # Background writes move the boundaries a little, so each run is judged by what it had reached.
    stopped = [item for item in results if item["reached"] is not None]
    assert bool(stopped) == (case["scenario"] != "arrive")
    for item in stopped:
        assert not (item["never_started"] and item["reached"]["second_task"]), item
        # Once the cancellation is stored, nothing continues the workflow.
        assert item["status"] == "cancelled" or not item["reached"]["cancelled"], item
    if stopped:
        assert sum(item["reached"]["second_task"] for item in stopped) > 5
        assert any(item["reached"]["cancelled"] for item in stopped) == cancels
