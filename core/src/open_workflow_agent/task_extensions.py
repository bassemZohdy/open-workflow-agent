"""Standard `use.extensions`: tasks that run before and after other tasks.

The profile follows the examples of Open Workflow 1.0.3 and its reference runtime. The result of
a hook is dropped: the extended task keeps its input and output. If `before` is left with `exit`,
its result takes the place of the task's own, and neither the task nor `after` runs. The
specification gives no order for two extensions of the same task, so these are not admitted.
"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any

from .definitions import pointer_token
from .errors import UnsupportedWorkflowFeature

# Marks an extended task in derived definitions. The official schema admits no such key.
EXTENSION_KEY = "$extension"
# `composite` was the one task of earlier versions that had sub-tasks, in sequence or parallel.
_COMPOSITE = frozenset({"do", "fork"})


def validate_extensions(workflow: Mapping[str, Any]) -> None:
    seen: dict[str, str] = {}
    for reference, extension in _extensions(workflow).items():
        target = extension["extend"]
        if seen and ("all" in seen or target == "all" or target in seen):
            raise UnsupportedWorkflowFeature(
                "extensions of the same task are not supported: their order is not specified",
                details={"reference": reference},
            )
        seen[target] = reference


def extended_workflow(workflow: Mapping[str, Any]) -> dict[str, Any]:
    """Mark each extended task in `do` and `use.functions` with the pointer of its extension."""
    targets = {item["extend"]: reference for reference, item in _extensions(workflow).items()}
    result = copy.deepcopy(dict(workflow))
    if targets:
        tasks = [result["do"]]
        tasks += [[{name: item}] for name, item in result["use"].get("functions", {}).items()]
        for items in tasks:
            _mark(items, targets)
    return result


def extensions_by_reference(workflow: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    """The extensions by pointer. As in the examples of the DSL, `when` needs no `${ }`."""
    return {
        reference: {**item, "when": f"${{ {item['when']} }}"}
        if "${" not in item.get("when", "${")
        else item
        for reference, item in _extensions(workflow).items()
    }


def _extensions(workflow: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    return {
        f"/use/extensions/{index}/{pointer_token(name)}": extension
        for index, item in enumerate(workflow.get("use", {}).get("extensions", []))
        for name, extension in item.items()
    }


def _mark(items: list[Any], targets: Mapping[str, str]) -> None:
    from .workflow import _task_scopes, task_kind

    for item in items:
        for definition in item.values():
            for _, nested in _task_scopes(definition):
                _mark(nested, targets)
            kind = task_kind(definition)
            target = "composite" if kind in _COMPOSITE else kind
            reference = targets.get(target, targets.get("all"))
            if reference is not None:
                definition[EXTENSION_KEY] = reference
