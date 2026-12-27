"""Proposed tests of the feature tracker in which the process of a workflow is killed.

``tests/fixtures/proposed-restart-tests.json`` holds the cases, and
``engines/langgraph-js/test/proposed-restart-tests.test.ts`` runs them too. ``restart`` is when the
next process starts, and ``ends`` holds the least and most seconds until the workflow ends, both
since its start. ``calls`` are the prompts that the model gets from all processes together. It never
answers one with ``hold``. The first process is killed while the workflow waits. If ``kill`` is
``decision`` it is killed when it has just stored which branch of a ``fork`` won. With ``cancel`` it
first cancels the waiting workflow and then receives the ``late`` events. With ``child`` the
workflow has ended with ``output`` before the kill, and a child that it does not wait for, one of
``workflows``, goes on and ends with this output.
"""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from _published_file import published_json
from engine_cases import engine_cases

ROOT = Path(__file__).resolve().parents[2]
WORKER = Path(__file__).with_name("_proposed_restart_worker.py")
CASES = json.loads(
    (ROOT / "tests/fixtures/proposed-restart-tests.json").read_text(encoding="utf-8")
)


def process(directory, mode, name):
    paths = [str(path) for path in sys.path if path and Path(path).is_dir()]
    return subprocess.Popen(
        [sys.executable, str(WORKER), str(directory), mode, name],
        cwd=directory,
        env={**os.environ, "PYTHONPATH": os.pathsep.join(paths)},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=(directory / f"{mode}.log").open("wb"),
    )


def finish(directory, mode, name):
    with process(directory, mode, name) as worker:
        try:
            code = worker.wait(timeout=60)
        finally:
            worker.kill()
    assert code == 0, (directory / f"{mode}.log").read_text(encoding="utf-8")[-4000:]
    return json.loads((directory / f"{mode}.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize(
    "name,engine_type", [case for case in engine_cases() if case[0] in ("adk", "langgraph")]
)
@pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['test']}-{case['id']}")
def test_killed_workflows_continue_alike_on_every_engine(tmp_path, case, name, engine_type):
    native = engine_type().native
    if not (native.available if name == "adk" else native.task_nodes_available):
        assert os.getenv("OWA_TEST_REQUIRED_ENGINE") != name
        pytest.skip("only the engine's own SDK continues a workflow in another process")
    (tmp_path / "case.json").write_text(json.dumps(case), encoding="utf-8")
    with process(tmp_path, "start", name) as first:
        try:
            until = time.monotonic() + 60
            while not (tmp_path / "ready.json").exists():
                assert first.poll() is None and time.monotonic() < until, (
                    tmp_path / "start.log"
                ).read_text(encoding="utf-8")[-4000:]
                time.sleep(0.02)
        finally:
            first.kill()
    started = published_json(tmp_path / "ready.json")["started"]
    time.sleep(max(0, started + case["restart"] - time.time()))

    expected = {key: case[key] for key in ("output", "error") if key in case}
    if "child" in case:
        expected = {"output": case["child"]}
    endings = [] if "cancel" in case else ["faulted" if "error" in case else "completed"]
    result = finish(tmp_path, "continue", name)
    least, most = case["ends"]
    assert least <= result.pop("ended") - started <= most
    assert result == {**expected, "endings": endings}

    # The workflow has ended for good: a third process finds the same outcome and does nothing.
    result = finish(tmp_path, "again", name)
    del result["ended"]
    assert result == {**expected, "endings": []}
    calls = (tmp_path / "calls.jsonl").read_text(encoding="utf-8").splitlines()
    assert [json.loads(call) for call in calls] == case["calls"]
