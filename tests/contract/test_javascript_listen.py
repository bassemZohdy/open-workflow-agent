"""Workflows that listen: cases the JavaScript component must match, on Python.

``received`` holds the events that arrive before the workflow starts, and ``refused`` the messages
for those that are not accepted. Without ``output`` and ``error`` the schema must reject the
workflow.
"""

import json
from pathlib import Path

import pytest
from engine_cases import engine_cases
from test_javascript_emit import run_case

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-listen.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.asyncio
@pytest.mark.parametrize("fixture", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_listen_fixtures_match_python(tmp_path, fixture, name, engine_type):
    expected = {key: fixture[key] for key in ("output", "error", "refused") if key in fixture}
    outcome = await run_case(fixture, tmp_path, name, engine_type)
    del outcome["events"]
    assert outcome == expected
