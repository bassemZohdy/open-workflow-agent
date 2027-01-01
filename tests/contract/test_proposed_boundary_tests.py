"""Proposed test T59: events and stops at every boundary between the event storage and checkpoints.

``tests/fixtures/proposed-boundary-tests.json`` holds the cases, and
``engines/langgraph-js/test/proposed-boundary-tests.test.ts`` runs them too. The workflow listens
for both ``events``. The first one comes before the run, the second one while it waits, and then
the first one again. One process is run for each write to its storage, and ``scenario`` says what
happens there. ``stop`` kills the process. ``arrive`` lets the second event come at that moment.
``cancel`` cancels the waiting workflow before the second event comes, and kills the process.

After a kill another process gets the events again and resumes the workflow. One that was killed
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


@pytest.mark.skipif(not hasattr(os, "fork"), reason="the processes of these cases are forked")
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
    if cancels:
        # Once the cancellation is stored, nothing continues the workflow.
        first = outcomes.index(cancelled)
        assert all(outcome == cancelled for outcome in outcomes[first:])
        assert any(item["stopped"] for item in results[first:])
    else:
        assert outcomes[-1] == completed
    refused = [item["never_started"] for item in results]
    assert refused == sorted(refused, reverse=True), "a workflow with a checkpoint was refused"
    assert refused.count(False) > 10 and any(refused) == (case["scenario"] != "arrive")
