"""The data-schema cases the JavaScript component must match are core's own results."""

import json
from pathlib import Path

import pytest
from open_workflow_agent.catalog import FunctionCatalog
from open_workflow_agent.errors import WorkflowSemanticError
from open_workflow_agent.workflow import WorkflowExecutor, compile_workflow

CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-data-schema.json").read_text(
        encoding="utf-8"
    )
)
DOCUMENT = {"dsl": "1.0.3", "namespace": "tests", "name": "data-schema", "version": "1.0.0"}


def test_shared_data_schema_cases_record_the_violation_core_reports():
    executor = WorkflowExecutor(FunctionCatalog())
    for index, case in enumerate(CASES):
        specification = {"schema": {"document": case["schema"]}}
        task = {"set": {"n": 1}, "output": specification}
        definition = {"document": DOCUMENT, "do": [{"t": task}]}
        if "refused" in case:
            with pytest.raises(WorkflowSemanticError) as refused:
                compile_workflow(definition)
            assert refused.value.message == case["refused"], f"case {index}"
            continue
        plan = compile_workflow(definition)
        # Core validates against the plan's canonical, key-sorted source.
        canonical = plan.source["do"][0]["t"]["output"]
        violation = None
        try:
            executor._validate_data_schema(canonical, case["value"], "data")
        except WorkflowSemanticError as error:
            violation = {key: error.details[key] for key in ("path", "validator")}
        assert violation == case["violation"], f"case {index}"
