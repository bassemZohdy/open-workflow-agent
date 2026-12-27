"""The formats that tell a literal from an expression in the official schema."""

from __future__ import annotations

from typing import Any

import pytest
from open_workflow_agent.errors import WorkflowSchemaError
from open_workflow_agent.workflow import generate_default_workflow, validate_schema


def _definition(task: dict[str, Any]) -> dict[str, Any]:
    workflow = generate_default_workflow()
    workflow["do"] = [{"t": task}]
    return workflow


def _event(time: str) -> dict[str, Any]:
    return _definition({"emit": {"event": {"with": {"type": "a.b", "time": time}}}})


def _error(instance: str) -> dict[str, Any]:
    error = {"type": "https://errors.test/a", "status": 400, "instance": instance}
    return _definition({"raise": {"error": error}})


@pytest.mark.parametrize(
    "definition",
    [
        _event("2026-01-02T03:04:05Z"),
        _event("0000-02-29t23:59:60.25-07:30"),
        _event("${ .at }"),
        _error(""),
        _error("/do/0/a~1b/~0"),
        _error("${ .where }"),
    ],
)
def test_well_formed_literals_and_expressions_are_accepted(definition):
    validate_schema(definition)


@pytest.mark.parametrize(
    "definition",
    [
        _event("yesterday"),
        _event("2026-13-01T00:00:00Z"),
        _event("2026-02-29T00:00:00Z"),
        _event("2026-01-02T03:04:05"),
        _event("2026-01-02T12:59:60Z"),
        _event("2026-01-02T03:04:05Z\n"),
        _error("do/0"),
        _error("/a~2"),
        _error("/a~"),
    ],
)
def test_malformed_literals_are_refused(definition):
    with pytest.raises(WorkflowSchemaError, match="schema validation failed at do/0/t"):
        validate_schema(definition)
