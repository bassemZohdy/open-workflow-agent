"""Cron expressions give the same times here as in the JavaScript engine."""

import json
from datetime import datetime
from pathlib import Path

import pytest
from open_workflow_agent.errors import ScheduleValidationError
from open_workflow_agent.schedule_profile import next_due, parse_schedule

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-cron.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("case", CASES, ids=[case["cron"] for case in CASES])
def test_cron_matches_shared_fixture(case):
    if case.get("refused"):
        with pytest.raises(ScheduleValidationError, match="cron expression or deployment timezone"):
            parse_schedule({"cron": case["cron"]})
        return
    profile = parse_schedule({"cron": case["cron"]})
    time = datetime.fromisoformat(case["after"]).timestamp()
    for expected in case["due"]:
        time = next_due(profile, time, case["zone"])
        assert time == datetime.fromisoformat(expected).timestamp()
