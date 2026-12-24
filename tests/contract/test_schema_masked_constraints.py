"""Execute schema constraints which a sibling keyword otherwise masks.

The isolated selectors credit a row only when its keyword alone causes a rejection.
The rows here fail that test because a sibling also rejects the probe, or because no
valid instance could be generated. Each case below is a hand-written instance which the
real enclosing subschema accepts. A row is credited when a probe derived from it

* is rejected by the real enclosing subschema;
* is rejected with the smallest possible set of masking siblings removed; and
* is accepted when the row's keyword is removed as well.

So the keyword is the only remaining cause of rejection. The coverage bridge records
which siblings hid it. Python's Draft 2020-12 validator on the packaged OWS 1.0.3 schema only:
not runtime admission, not JavaScript, and no row is verified.
"""

import itertools

import pytest
from schema_constraint_support import (
    BRIDGE,
    MASKED_SELECTOR,
    declares_row_value,
    enclosing,
    valid,
    without,
)

WAIT = {"wait": {"seconds": 1}}
ENDPOINT = "https://example.com/"
ASYNCAPI = {
    "document": {"endpoint": ENDPOINT},
    "channel": "c",
    "message": {"payload": {}},
}
A2A = {"method": "message/send", "server": ENDPOINT}
MCP = {
    "method": "tools/list",
    "transport": {"http": {"endpoint": ENDPOINT}},
}
OAUTH2 = {"authority": ENDPOINT, "grant": "client_credentials"}

# Enclosing pointer -> an instance which the real subschema accepts.
INSTANCES = {
    "/properties/use/properties/extensions/items": {"e": {"extend": "all"}},
    "/$defs/taskList/items": {"t": WAIT},
    "/$defs/task": WAIT,
    "/$defs/callTask/oneOf/0": {"call": "asyncapi", "with": ASYNCAPI},
    "/$defs/callTask/oneOf/0/allOf/1/properties/call": "asyncapi",
    "/$defs/callTask/oneOf/0/allOf/1/properties/with": ASYNCAPI,
    "/$defs/callTask/oneOf/0/allOf/1/properties/with/properties/protocol": "amqp",
    "/$defs/callTask/oneOf/1": {
        "call": "grpc",
        "with": {
            "proto": {"endpoint": ENDPOINT},
            "service": {"name": "s", "host": "h"},
            "method": "m",
        },
    },
    "/$defs/callTask/oneOf/1/allOf/1/properties/call": "grpc",
    "/$defs/callTask/oneOf/2": {"call": "http", "with": {"method": "get", "endpoint": ENDPOINT}},
    "/$defs/callTask/oneOf/2/allOf/1/properties/call": "http",
    "/$defs/callTask/oneOf/2/allOf/1/properties/with/properties/output": "raw",
    "/$defs/callTask/oneOf/3": {
        "call": "openapi",
        "with": {"document": {"endpoint": ENDPOINT}, "operationId": "o"},
    },
    "/$defs/callTask/oneOf/3/allOf/1/properties/call": "openapi",
    "/$defs/callTask/oneOf/3/allOf/1/properties/with/properties/output": "raw",
    "/$defs/callTask/oneOf/4": {"call": "a2a", "with": A2A},
    "/$defs/callTask/oneOf/4/allOf/1/properties/call": "a2a",
    "/$defs/callTask/oneOf/4/allOf/1/properties/with/properties/method": "message/send",
    "/$defs/callTask/oneOf/5": {"call": "mcp", "with": MCP},
    "/$defs/callTask/oneOf/5/allOf/1/properties/call": "mcp",
    "/$defs/callTask/oneOf/5/allOf/1/properties/with": MCP,
    "/$defs/callTask/oneOf/5/allOf/1/properties/with/properties/method": "tools/list",
    "/$defs/callTask/oneOf/5/allOf/1/properties/with/properties/transport": MCP["transport"],
    "/$defs/callTask/oneOf/6": {"call": "custom"},
    "/$defs/callTask/oneOf/6/allOf/1/properties/call": "custom",
    "/$defs/forkTask": {"fork": {"branches": [{"t": WAIT}]}},
    "/$defs/doTask": {"do": [{"t": WAIT}]},
    "/$defs/emitTask": {
        "emit": {"event": {"with": {"source": ENDPOINT, "type": "x"}}},
    },
    "/$defs/emitTask/allOf/1/properties/emit/properties/event/properties/with": {
        "source": ENDPOINT,
        "type": "x",
    },
    "/$defs/forTask": {"for": {"in": "${ . }"}, "do": [{"t": WAIT}]},
    "/$defs/forTask/allOf/1/properties/for/properties/in": "${ . }",
    "/$defs/listenTask": {"listen": {"to": {"one": {"with": {"type": "x"}}}}},
    "/$defs/listenTask/allOf/1/properties/listen/properties/read": "data",
    "/$defs/raiseTask": {"raise": {"error": "e"}},
    "/$defs/runTask": {"run": {"workflow": {"namespace": "n", "name": "w", "version": "1.0.0"}}},
    "/$defs/runTask/allOf/1/properties/run": {
        "workflow": {"namespace": "n", "name": "w", "version": "1.0.0"}
    },
    "/$defs/runTask/allOf/1/properties/run/properties/return": "stdout",
    "/$defs/runTask/allOf/1/properties/run/oneOf/0/properties/container/properties/pullPolicy": (
        "always"
    ),
    "/$defs/runTask/allOf/1/properties/run/oneOf/1/properties/script": {
        "language": "python",
        "code": "x",
    },
    "/$defs/setTask": {"set": {"a": 1}},
    "/$defs/switchTask": {"switch": [{"c": {"then": "end"}}]},
    "/$defs/switchTask/allOf/1/properties/switch": [{"c": {"then": "end"}}],
    "/$defs/switchTask/allOf/1/properties/switch/items": {"c": {"then": "end"}},
    "/$defs/tryTask": {"try": [{"t": WAIT}], "catch": {}},
    "/$defs/waitTask": WAIT,
    "/$defs/flowDirective/anyOf/0": "end",
    "/$defs/authenticationPolicy": {"basic": {"username": "u", "password": "p"}},
    "/$defs/authenticationPolicy/oneOf/3/properties/oauth2": OAUTH2,
    "/$defs/authenticationPolicy/oneOf/3/properties/oauth2/oneOf/0": OAUTH2,
    "/$defs/authenticationPolicy/oneOf/4/properties/oidc": OAUTH2,
    "/$defs/oauth2AuthenticationProperties/properties/grant": "client_credentials",
    "/$defs/oauth2AuthenticationProperties/properties/client/properties/authentication": (
        "client_secret_basic"
    ),
    "/$defs/oauth2AuthenticationProperties/properties/request/properties/encoding": (
        "application/json"
    ),
    "/$defs/eventProperties/properties/data": {},
    "/$defs/eventConsumptionStrategy": {"one": {"with": {"type": "x"}}},
    "/$defs/eventConsumptionStrategy/oneOf/2": {"one": {"with": {"type": "x"}}},
    "/$defs/eventFilter": {"with": {"type": "x"}},
    "/$defs/extension/properties/extend": "all",
    "/$defs/retryPolicy/properties/backoff": {"constant": {}},
    "/$defs/schema": {"document": {"type": "object"}},
    "/$defs/containerLifetime": {"cleanup": "always"},
    "/$defs/containerLifetime/properties/cleanup": "always",
    "/$defs/asyncApiMessageConsumptionPolicy": {"amount": 1},
}
# Probes that no generic edit of the accepted instance produces.
EXTRA_PROBES = {
    "/$defs/containerLifetime": [
        {"cleanup": "eventually"},
        {"cleanup": "always", "after": {"seconds": 1}},
    ],
    "/$defs/callTask/oneOf/6/allOf/1/properties/call": ["http"],
}


def _pointer(row):
    return row["pointer"][: -len("/" + row["keyword"])]


def _probes(row, instance):
    """Groups of probes; every group must contain an isolated rejection."""
    if row["keyword"] == "required":
        return [
            [{key: item for key, item in instance.items() if key != name}] for name in row["value"]
        ]
    probes = [*EXTRA_PROBES.get(_pointer(row), []), {}, [], "x", 1, None, True]
    if isinstance(instance, list):
        probes += [instance * 2, [1]]
    if isinstance(instance, dict):
        probes.append({**instance, "__unknown__": 1})
        for name, value in instance.items():
            probes.append({key: item for key, item in instance.items() if key != name})
            probes.append({**instance, "__second__": value})
            probes += [{**instance, name: item} for item in ({}, [], "x", 1, None)]
        # An invalid common task property is visible only through the inherited definition.
        probes.append({**instance, "metadata": 1})
    if row["keyword"] != "type":
        # A value of another JSON type would only repeat the enclosing type constraint.
        probes = [probe for probe in probes if type(probe) is type(instance)]
    return [probes]


def _isolate(sub, keyword, probes):
    """The smallest masking sibling set, with a probe that only ``keyword`` then rejects."""
    siblings = sorted(set(sub) - {keyword, "$defs", "title", "description", "default"})
    rejected = [probe for probe in probes if not valid(sub, probe)]
    for size in range(len(siblings) + 1):
        for mask in itertools.combinations(siblings, size):
            bare = sub
            for name in mask:
                bare = without(bare, name)
            control = without(bare, keyword)
            for probe in rejected:
                if not valid(bare, probe) and valid(control, probe):
                    return mask, probe
    return None


def _evaluate(row):
    """Return one (mask, probe) per required rejection, or None when any is missing."""
    instance = INSTANCES[_pointer(row)]
    sub = enclosing(row, row["keyword"])
    if not declares_row_value(row, sub):
        return None
    assert valid(sub, instance), row["id"]
    found = [_isolate(sub, row["keyword"], probes) for probes in _probes(row, instance)]
    return None if None in found else found


def _reason(cases):
    siblings = sorted({name for mask, _ in cases for name in mask})
    removed = f"masking siblings removed: {', '.join(siblings)}" if siblings else "no mask needed"
    return (
        "Executed from a hand-written instance against the packaged schema with Python's "
        f"Draft 2020-12 validator ({removed}); not runtime admission, not JavaScript, not verified."
    )


ROWS = {
    row["id"]: row
    for row in BRIDGE["schema_constraint_inventory"]
    if not set(row["runner_selectors"]) - {MASKED_SELECTOR}
    and row["pointer"].endswith("/" + row["keyword"])
    and _pointer(row) in INSTANCES
}
EVALUATED = {row_id: _evaluate(row) for row_id, row in ROWS.items()}
CREDITED = [row_id for row_id, cases in EVALUATED.items() if cases is not None]


@pytest.mark.parametrize("row_id", CREDITED)
def test_keyword_is_the_only_cause_once_masking_siblings_are_removed(row_id):
    row = ROWS[row_id]
    sub = enclosing(row, row["keyword"])
    assert valid(sub, INSTANCES[_pointer(row)])
    for mask, probe in EVALUATED[row_id]:
        assert not valid(sub, probe)
        bare = {key: item for key, item in sub.items() if key not in mask}
        assert row["keyword"] in bare and not valid(bare, probe)
        assert valid(without(bare, row["keyword"]), probe)


def test_every_instance_belongs_to_an_extracted_row():
    assert set(INSTANCES) == {_pointer(row) for row in ROWS.values()}
    assert set(EXTRA_PROBES) <= set(INSTANCES)


def test_masked_credit_set_matches_the_coverage_bridge():
    credited = {
        row["id"]: row
        for row in BRIDGE["schema_constraint_inventory"]
        if MASKED_SELECTOR in row["runner_selectors"]
    }
    assert set(credited) == set(CREDITED) and credited
    for row_id, row in credited.items():
        assert row["status"] == "executed"
        assert row["reason"] == _reason(EVALUATED[row_id])
