"""Workflows with ``evaluate.mode``: cases the JavaScript component must match, on Python.

In ``loose`` mode any text in an expression slot is jq, and stays text if that fails. The cases
have the form of ``test_javascript_emit.py``, with ``events`` only where something is published.
"""

import json
from pathlib import Path

import pytest
from engine_cases import engine_cases
from test_javascript_emit import run_case

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-loose-mode.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.asyncio
@pytest.mark.parametrize("fixture", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_same_loose_mode_fixtures_match_python(tmp_path, fixture, name, engine_type):
    expected = {key: fixture[key] for key in ("output", "error") if key in fixture}
    expected["events"] = fixture.get("events", [])
    assert await run_case(fixture, tmp_path, name, engine_type) == expected
