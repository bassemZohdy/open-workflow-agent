"""Proposed tests of the feature tracker about schedules, with killed processes.

``tests/fixtures/proposed-schedule-tests.json`` holds the cases, and
``engines/langgraph-js/test/proposed-schedule-tests.test.ts`` runs them too. All times are seconds
since the schedule was created, by a clock that is the test's own. A process of ``processes`` starts
with the clock at ``from``. With ``at`` the clock has gone on since the process before it, and this
one starts at that time. ``kill`` is when it is killed: at a time, when a run is ``due`` but not yet
created, or when it is ``created`` but has not begun. The last process cancels the schedule after
the last expected call. ``calls`` are the calls of the model with the least and most time of each,
and ``runs`` are the states of the runs in the end. ``events`` have a time, a type and a number.
``fields`` are the tests ``P-AS…`` of the fields whose effect the case shows, with values that the
schema refuses.
"""

import copy
import json
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from engine_cases import engine_cases
from open_workflow_agent.errors import WorkflowSchemaError
from open_workflow_agent.workflow import compile_workflow

ROOT = Path(__file__).resolve().parents[2]
WORKER = Path(__file__).with_name("_proposed_schedule_worker.py")
CASES = json.loads(
    (ROOT / "tests/fixtures/proposed-schedule-tests.json").read_text(encoding="utf-8")
)
FIELDS = [
    pytest.param(case, field, id=name)
    for case in CASES
    for name, field in case.get("fields", {}).items()
]
START = 1774699200  # 2026-03-28T12:00:00Z


class Process:
    def __init__(self, directory, name, options, number):
        self.log = directory / f"{number}.log"
        paths = [str(path) for path in sys.path if path and Path(path).is_dir()]
        self.worker = subprocess.Popen(
            [sys.executable, str(WORKER), str(directory), name, json.dumps(options)],
            cwd=directory,
            # The time zone of the machine must not matter.
            env={**os.environ, "PYTHONPATH": os.pathsep.join(paths), "TZ": "America/New_York"},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=self.log.open("wb"),
            text=True,
        )
        self.lines = queue.Queue()
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.reader.start()

    def read(self):
        for line in self.worker.stdout:
            self.lines.put(json.loads(line))
        self.lines.put(None)

    def next(self, until):
        """The next line that the process writes, or ``None`` when it is late."""
        try:
            line = self.lines.get(timeout=max(0, until - time.time()))
        except queue.Empty:
            return None
        assert line is not None, self.log.read_text(encoding="utf-8")[-4000:]
        return line


@pytest.mark.parametrize(
    "name,engine_type", [case for case in engine_cases() if case[0] in ("adk", "langgraph")]
)
@pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['test']}-{case['id']}")
def test_schedules_go_on_alike_on_every_engine(tmp_path, case, name, engine_type):
    native = engine_type().native
    if not (native.available if name == "adk" else native.task_nodes_available):
        assert os.getenv("OWA_TEST_REQUIRED_ENGINE") != name
        pytest.skip("only the engine's own SDK continues a workflow in another process")
    (tmp_path / "case.json").write_text(json.dumps(case), encoding="utf-8")
    calls, begun, first = [], 0.0, 0
    for number, planned in enumerate(case["processes"]):
        options = {"start": START, "create": number == 0, **planned}
        if "at" in planned:
            options |= {"from": first, "late": begun}
            time.sleep(max(0, begun + planned["at"] - first - time.time()))
        process = Process(tmp_path, name, options, number)
        try:
            ready = process.next(time.time() + 60)
            assert ready is not None and "ready" in ready, ready
            begun, first = ready["begun"], options["from"]
            kill = planned.get("kill")
            most = kill if isinstance(kill, int) else max(call[1] for call in case["calls"])
            until = begun + most - first + (30 if isinstance(kill, str) else 0)
            while kill is not None or len(calls) < len(case["calls"]):
                line = process.next(until)
                if line is None or "stopped" in line:
                    assert line is not None or not isinstance(kill, str), "it did not stop"
                    break
                calls.append((line["at"], line["call"]))
            if kill is None:
                while (line := process.next(time.time() + 1)) is not None:
                    calls.append((line["at"], line["call"]))
                process.worker.stdin.write("\n")
                process.worker.stdin.flush()
                line = process.next(time.time() + 30)
                assert line == {"runs": case["runs"]}, (line, calls)
                assert process.worker.wait(timeout=30) == 0
        finally:
            process.worker.kill()
            process.worker.wait()
            process.reader.join(timeout=10)
            process.worker.stdin.close()
            process.worker.stdout.close()

    calls.sort(key=lambda call: (json.dumps(call[1]), call[0]))
    expected = sorted(case["calls"], key=lambda call: (json.dumps(call[2]), call[0]))
    assert [call for _, call in calls] == [call for _, _, call in expected], calls
    for (at, _), (least, most, _) in zip(calls, expected, strict=True):
        assert least - 0.01 <= at <= most, (calls, expected)


@pytest.mark.parametrize("case,field", FIELDS)
def test_wrong_values_of_a_schedule_field_are_refused(case, field):
    document = {"dsl": "1.0.3", "namespace": "tests", "name": case["id"], "version": "1.0.0"}
    definition = {"document": document, **case["workflow"]}
    assert compile_workflow(definition).source == definition
    for value in field["invalid"]:
        changed = copy.deepcopy(definition)
        *path, last = field["at"].split("/")[1:]
        node = changed
        for part in path:
            node = node[part]
        node[last] = value
        with pytest.raises(WorkflowSchemaError):
            compile_workflow(changed)
