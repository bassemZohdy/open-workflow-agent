"""Show each extracted schema constraint at work in a whole workflow, at admission.

`tests/fixtures/schema-constraint-workflows.json` holds valid workflows and, for each
constraint, one of three effects:

* `rejects`: with a value changed, the workflow is rejected. It is accepted once the
  constraint is removed from the official schema, so nothing else rejects it. Where another
  constraint rejects the same value, `hidden_by` names it, and both are removed.
* `allows`: the workflow is accepted, and rejected once the constraint is removed.
* `accepts`: a default, or an object open to unknown properties. The changed workflow is
  accepted; there is no rejection to show.

The Node package runs the same file against its own loader. Only schema validation is
covered: a workflow accepted here can still use a feature that the runtime does not enable.
"""

import copy
import json

import pytest
from jsonschema import Draft202012Validator
from open_workflow_agent.errors import WorkflowSchemaError
from open_workflow_agent.workflow import compile_workflow, load_workflow_text, validate_schema
from schema_constraint_support import BRIDGE, REPOSITORY, ROOT, resolve, unescape

FIXTURE = json.loads(
    (REPOSITORY / "tests/fixtures/schema-constraint-workflows.json").read_text(encoding="utf-8")
)
WORKFLOWS = FIXTURE["workflows"]
CONSTRAINTS = {case["id"]: case for case in FIXTURE["constraints"]}
ROWS = {row["id"]: row for row in BRIDGE["schema_constraint_inventory"]}
# No workflow can show these: nothing refers to `processResult` and `asyncApiInboundMessage`,
# another branch rejects or accepts the same values as the first two rows.
NOT_SHOWN = {
    "SC0455",
    "SC0614",
    *(f"SC{number:04d}" for number in (*range(732, 738), *range(747, 750))),
}


def _changed(workflow, change):
    if change["at"] == "":
        return change["value"]
    result = copy.deepcopy(workflow)
    *parents, last = [unescape(part) for part in change["at"].split("/")[1:]]
    node = result
    for part in parents:
        node = node[int(part)] if isinstance(node, list) else node[part]
    node[int(last) if isinstance(node, list) else last] = change["value"]
    return result


def _accepts_without(pointers, workflow):
    schema = copy.deepcopy(ROOT)
    for pointer in pointers:
        parent, _, keyword = pointer.rpartition("/")
        del resolve(parent, schema)[keyword]
    return Draft202012Validator(schema).is_valid(workflow)


@pytest.mark.parametrize("name", WORKFLOWS)
def test_every_base_workflow_is_valid(name):
    validate_schema(WORKFLOWS[name])


@pytest.mark.parametrize("row_id", CONSTRAINTS)
def test_constraint_decides_the_admission_of_a_whole_workflow(row_id):
    case = CONSTRAINTS[row_id]
    workflow = WORKFLOWS[case["workflow"]]
    if case["effect"] == "allows":
        assert not _accepts_without([case["pointer"]], workflow)
        return
    changes = [(_changed(workflow, change), change) for change in case["changes"]]
    assert changes
    for changed, change in changes:
        if case["effect"] == "accepts":
            validate_schema(changed)
            continue
        with pytest.raises(WorkflowSchemaError):
            compile_workflow(load_workflow_text(json.dumps(changed)))
        hidden_by = change.get("hidden_by", [])
        assert not _accepts_without(hidden_by, changed)
        assert _accepts_without([*hidden_by, case["pointer"]], changed)


def test_every_executed_row_is_shown_or_named_as_impossible():
    executed = {row_id for row_id, row in ROWS.items() if row["status"] == "executed"}
    assert set(CONSTRAINTS) | NOT_SHOWN == executed
    assert not set(CONSTRAINTS) & NOT_SHOWN
    for row_id, case in CONSTRAINTS.items():
        row = ROWS[row_id]
        assert case["pointer"] == row["pointer"]
        open_or_default = row["keyword"] == "default" or row["value"] is True
        assert (case["effect"] == "accepts") is open_or_default
        if case["effect"] == "rejects" and row["keyword"] == "required":
            assert len(case["changes"]) == len(row["value"])
