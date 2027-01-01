"""Proposed test T65: identities stay the same when another process continues a workflow.

``tests/fixtures/proposed-identity-tests.json`` holds the case, and
``engines/langgraph-js/test/proposed-identity-tests.test.ts`` runs it too. A workflow starts a child
that starts itself once more, and the process is killed while the innermost one waits. Two copies of
the storage are then continued, each by a process of its own. ``before`` and ``after`` are the
requests up to the kill and after it, ``answers`` the statuses that they get, and ``operations``
numbers the different idempotency keys. Both copies have to send the same keys: a retry repeats
the key of its call, and each iteration and each level of the recursion has another one.

The innermost workflow fails, and only the handler around the call of it may catch this.
"""

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest
from _published_file import published_json
from engine_cases import engine_cases
from scripted_http_server import scripted_http_server

ROOT = Path(__file__).resolve().parents[2]
WORKER = Path(__file__).with_name("_proposed_identity_worker.py")
CASES = json.loads(
    (ROOT / "tests/fixtures/proposed-identity-tests.json").read_text(encoding="utf-8")
)


def run_until(directory, mode, name, file):
    """Runs a process until it has written the file, and kills it."""
    paths = [str(path) for path in sys.path if path and Path(path).is_dir()]
    log = directory / f"{mode}.log"
    with (
        log.open("wb") as output,
        subprocess.Popen(
            [sys.executable, str(WORKER), str(directory), mode, name],
            cwd=directory,
            env={**os.environ, "PYTHONPATH": os.pathsep.join(paths)},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=output,
        ) as process,
    ):
        try:
            until = time.monotonic() + 60
            while not (directory / file).exists():
                assert process.poll() is None and time.monotonic() < until, log.read_text(
                    encoding="utf-8"
                )[-4000:]
                time.sleep(0.02)
        finally:
            process.kill()
    return published_json(directory / file)


@pytest.mark.parametrize(
    "name,engine_type", [case for case in engine_cases() if case[0] in ("adk", "langgraph")]
)
@pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['test']}-{case['id']}")
def test_identities_are_the_same_after_a_restart_on_every_engine(tmp_path, case, name, engine_type):
    native = engine_type().native
    if not (native.available if name == "adk" else native.task_nodes_available):
        assert os.getenv("OWA_TEST_REQUIRED_ENGINE") != name
        pytest.skip("only the engine's own SDK continues a workflow in another process")
    first = tmp_path / "first"
    first.mkdir()
    before, after = len(case["before"]), len(case["after"])
    statuses = case["answers"] + case["answers"][before:]
    answers = [{"status": status, "body": "{}"} for status in statuses]
    with scripted_http_server(answers) as (port, requests):
        given = {**case["input"], "url": f"http://127.0.0.1:{port}"}
        (first / "case.json").write_text(json.dumps({**case, "input": given}), encoding="utf-8")
        ready = run_until(first, "start", name, "ready.json")
        assert len(requests) == before
        copies = [tmp_path / "second", tmp_path / "third"]
        for copy in copies:
            shutil.copytree(first, copy)
        ended = [run_until(copy, "continue", name, "ended.json") for copy in copies]
        sent = [
            ([request["target"], request["body"]], request["operation"]) for request in requests
        ]

    assert [what for what, _ in sent] == case["before"] + case["after"] * 2
    assert sent[before : before + after] == sent[before + after :]
    keys = [key for _, key in sent[: before + after]]
    assert [list(dict.fromkeys(keys)).index(key) for key in keys] == case["operations"]

    # The chain of the recursion, from the outermost workflow to the innermost one.
    identities = ready["identities"]
    chain = [ready["id"]]
    while child := [one for one, its in identities.items() if its["parent"] == chain[-1]]:
        chain += child
    assert len(chain) == len(identities) == 3
    assert [identities[one]["task"] for one in chain] == case["parents"]
    for result in ended:
        assert (result["status"], result["error"]) == ("completed", None)
        assert result["output"].pop("ids") == chain[1:]
        assert result["output"].pop("url") == given["url"]
        assert result["output"] == case["output"]
        assert result["identities"] == identities
    # How the engine names an execution is its own matter, and nothing else shows it.
    natives = {its["native"] for its in identities.values()}
    assert len(natives) == 3
    assert not natives & {*chain, *keys}
