"""The `{name}` templates of protocol addresses, beside the shared cases that every engine runs."""

from __future__ import annotations

import pytest
from open_workflow_agent.endpoint_templates import (
    expand_endpoint_templates,
    validate_endpoint_templates,
)
from open_workflow_agent.errors import ExpressionError, ToolError, UnsupportedWorkflowFeature
from open_workflow_agent.workflow import compile_workflow

HOST = "https://service.test"


def _filled(address: str, data: object) -> str:
    payload = {"endpoint": address}
    return expand_endpoint_templates(payload, payload, data)["endpoint"]


@pytest.mark.parametrize(
    "value,text",
    [("a b/c", "a%20b%2Fc"), (True, "true"), (None, ""), (3, "3"), (3.0, "3"), (-0.0, "0")],
)
def test_a_value_becomes_encoded_text(value, text):
    assert _filled(f"{HOST}/{{x}}", {"x": value}) == f"{HOST}/{text}"


@pytest.mark.parametrize("value", [{}, [], "\ud800"])
def test_a_value_that_is_not_plain_text_is_an_expression_error(value):
    with pytest.raises(ExpressionError, match="endpoint template needs") as raised:
        _filled(f"{HOST}/{{x}}", {"x": value})
    assert raised.value.status_code == 400


def test_only_written_addresses_are_templates():
    written = {"document": {"endpoint": f"{HOST}/{{x}}"}, "body": {"url": "{x}"}, "headers": {}}
    given = {**written, "headers": {"url": "{x}"}, "query": {"uri": "{x}"}}
    filled = expand_endpoint_templates(given, written, {"x": 1})
    assert filled == {**given, "document": {"endpoint": f"{HOST}/1"}}
    assert given["document"] == written["document"]
    for source in ({"endpoint": "${ .url }"}, "${ . }", None, {}):
        plain = {"endpoint": HOST}
        assert expand_endpoint_templates(plain, source, {}) == plain
        with pytest.raises(ToolError):
            expand_endpoint_templates({"endpoint": f"{HOST}/{{x}}"}, source, {"x": 1})


@pytest.mark.parametrize("address", ["", "/{x}", "/{a.b}", "/{a-b}?q={_c}", "/${ {a: 1} | .a }"])
def test_supported_addresses_are_admitted(address):
    validate_endpoint_templates({"endpoint": HOST + address, "body": {"url": "{+x}"}}, "/with")


@pytest.mark.parametrize(
    "address",
    ["/{+x}", "/{x,y}", "/{x:3}", "/{x*}", "/{.x}", "/{$x}", "/{a..b}", "/{}", "/{{x}}", "/{x"]
    + ["/x}", "/{x}/${.y}"],
)
@pytest.mark.parametrize("call", ["http", "mcp", "openapi", "a2a"])
def test_unsupported_templates_are_refused_before_the_run(call, address):
    arguments, reference = {
        "http": ({"method": "GET", "endpoint": {"uri": HOST + address}}, "endpoint/uri"),
        "mcp": (
            {"method": "tools/list", "transport": {"http": {"endpoint": HOST + address}}},
            "transport/http/endpoint",
        ),
        "openapi": (
            {"document": {"endpoint": HOST + address}, "operationId": "op"},
            "document/endpoint",
        ),
        "a2a": ({"method": "tasks/list", "server": HOST + address}, "server"),
    }[call]
    workflow = {
        "document": {"dsl": "1.0.3", "namespace": "t", "name": "n", "version": "1.0.0"},
        "do": [{"c": {"call": call, "with": arguments}}],
    }
    with pytest.raises(UnsupportedWorkflowFeature) as raised:
        compile_workflow(workflow)
    assert raised.value.details == {"reference": f"/do/0/c/with/{reference}"}
