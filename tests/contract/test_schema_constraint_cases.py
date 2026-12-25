"""Keep the schema-constraint cases shared with the JavaScript validator equal to Python's own.

The three constraint suites choose the probes and assert Python's verdicts. This file writes
the same probes and verdicts to a fixture, which the Node package runs against the validator
that its engine uses. After changing a probe, run it as a script (from the repository root):

    uv run python tests/contract/test_schema_constraint_cases.py
"""

import json

import test_schema_masked_constraints as masked
import test_schema_required_constraints as required
import test_schema_value_constraints as value
from schema_constraint_support import BRIDGE, REPOSITORY, enclosing, valid

FIXTURE = REPOSITORY / "tests/fixtures/schema-constraint-cases.json"
ROWS = {row["id"]: row for row in BRIDGE["schema_constraint_inventory"]}


def _checks(row_id):
    """Checks of one row: [keywords removed from its subschema, instance, whether it is valid]."""
    row = ROWS[row_id]
    if row_id in required.CREDITED:
        instance = required.EVALUATED[row_id][0]
        return [[[], instance, True]] + [
            [[], {key: item for key, item in instance.items() if key != name}, False]
            for name in row["value"]
        ]
    if row_id in value.CREDITED:
        rejected, accepted, _ = value.PROBES[row_id]
        isolated = [[[row["keyword"]], rejected, True], [[], rejected, False]]
        # An open object and a default have no rejection to isolate.
        return ([] if value.ACCEPTANCE_ONLY(row) else isolated) + [
            [[], instance, True] for instance in accepted
        ]
    checks = [[[], masked.INSTANCES[masked._pointer(row)], True]]
    for mask, probe in masked.EVALUATED[row_id]:
        checks += [
            [[], probe, False],
            [list(mask), probe, False],
            [[*mask, row["keyword"]], probe, True],
        ]
    return checks


def _render():
    credited = {*required.CREDITED, *value.CREDITED, *masked.CREDITED}
    lines = [
        json.dumps(
            {
                "id": row_id,
                "pointer": ROWS[row_id]["pointer"],
                "keyword": ROWS[row_id]["keyword"],
                "checks": _checks(row_id),
            },
            ensure_ascii=False,
        )
        for row_id in sorted(credited)
    ]
    return "[\n" + ",\n".join(lines) + "\n]\n"


def test_shared_cases_are_the_probes_that_python_executes():
    assert FIXTURE.read_text(encoding="utf-8") == _render()


def test_shared_cases_cover_every_executed_row_and_hold_in_python():
    cases = json.loads(FIXTURE.read_text(encoding="utf-8"))
    executed = [row_id for row_id, row in ROWS.items() if row["status"] == "executed"]
    assert [case["id"] for case in cases] == sorted(executed)
    for case in cases:
        sub = enclosing(ROWS[case["id"]], case["keyword"])
        assert case["checks"]
        for removed, instance, accepted in case["checks"]:
            assert set(removed) <= set(sub)
            schema = {key: item for key, item in sub.items() if key not in removed}
            assert valid(schema if removed else sub, instance) is accepted, case["id"]


if __name__ == "__main__":
    FIXTURE.write_text(_render(), encoding="utf-8", newline="\n")
