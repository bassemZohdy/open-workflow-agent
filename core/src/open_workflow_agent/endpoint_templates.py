"""The `{name}` templates of protocol addresses (Open Workflow 1.0.3, "URI Template").

Only an address written in the workflow is a template. One computed by an
expression is used as it is, so it must already be a complete address.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator, Mapping
from typing import Any, cast
from urllib.parse import quote

from .errors import ExpressionError, ToolError, UnsupportedWorkflowFeature
from .expressions import literal_segments
from .protocols import PROTOCOL_DATA_FIELDS

_ENDPOINT_KEYS = frozenset({"endpoint", "server", "uri", "url"})
# A name is taken as it is: a dot is a part of it, not a path into the data.
_VARIABLE = re.compile(r"\{([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\}")
_BRACE = re.compile(r"[{}]")


def validate_endpoint_templates(value: Any, reference: str) -> None:
    """Refuse forms that the specification does not support before anything runs."""
    for path, text in _addresses(value, reference):
        if "${" in text:
            try:
                literals = literal_segments(text)
            except ExpressionError:
                continue  # The expression itself is wrong, which its own check reports.
            valid = not any(_BRACE.search(part) for part in literals)
        else:
            valid = _BRACE.search(_VARIABLE.sub("", text)) is None
        if not valid:
            raise UnsupportedWorkflowFeature(
                "endpoint template is not supported: only {name} in an address "
                "without expressions is",
                details={"reference": path},
            )


def expand_endpoint_templates(payload: Mapping[str, Any], source: Any, data: Any) -> dict[str, Any]:
    """Fill in the addresses of an evaluated `payload` whose text is that of its `source`."""

    def expand(value: Any, written: Any, key: str | None = None) -> Any:
        if isinstance(value, Mapping):
            fields = written if isinstance(written, Mapping) else {}
            return {
                name: item
                if name in PROTOCOL_DATA_FIELDS or name == "headers"
                else expand(item, fields.get(name), str(name))
                for name, item in value.items()
            }
        if key not in _ENDPOINT_KEYS or not isinstance(value, str) or not _BRACE.search(value):
            return value
        if value != written or "${" in value:
            raise ToolError("protocol endpoint templates are not supported")
        return _expand(value, data)

    return cast(dict[str, Any], expand(payload, source))


def _addresses(value: Any, reference: str, key: str | None = None) -> Iterator[tuple[str, str]]:
    if isinstance(value, Mapping):
        for name, item in value.items():
            if name not in PROTOCOL_DATA_FIELDS and name != "headers":
                yield from _addresses(item, f"{reference}/{name}", str(name))
    elif key in _ENDPOINT_KEYS and isinstance(value, str):
        yield reference, value


def _expand(template: str, data: Any) -> str:
    fields = data if isinstance(data, Mapping) else {}

    def part(text: str) -> str:
        filled = _VARIABLE.sub(lambda match: _text(match[1], fields.get(match[1])), text)
        # A URL drops such a segment, and would then reach another path.
        if filled != text and filled.lower().replace("%2e", ".") in {".", ".."}:
            raise _failure("endpoint template value would change the path")
        return filled

    return _parts(template, part)


def _parts(template: str, change: Callable[[str], str]) -> str:
    return re.sub(r"[^/?#]+", lambda match: change(match[0]), template)


def _text(name: str, value: Any) -> str:
    if value is None:
        return ""
    if type(value) is bool:
        return "true" if value else "false"
    if type(value) is float and value.is_integer():
        value = int(value)
    if type(value) in {str, int, float}:
        try:
            return quote(str(value), safe="")
        except UnicodeEncodeError:
            pass
    raise _failure(f"endpoint template needs text, a number, a boolean or null: {name}")


def _failure(message: str) -> ExpressionError:
    return ExpressionError(message, details={"reason": "invalid_endpoint_value"})
