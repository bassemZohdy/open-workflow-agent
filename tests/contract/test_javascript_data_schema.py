"""The data-schema cases the JavaScript component must match are core's own results."""

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from open_workflow_agent.catalog import FunctionCatalog
from open_workflow_agent.config import ExternalCatalogConfig
from open_workflow_agent.errors import WorkflowSemanticError
from open_workflow_agent.external_catalog import ExternalCatalogResolver
from open_workflow_agent.protocols import HttpClient
from open_workflow_agent.resources import schema_registry
from open_workflow_agent.workflow import (
    WorkflowExecutor,
    compile_workflow,
    resolve_and_compile_workflow,
)

ALL_CASES = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures/javascript-data-schema.json").read_text(
        encoding="utf-8"
    )
)
CASES = [case for case in ALL_CASES if "documents" not in case]
RESOURCE_CASES = [case for case in ALL_CASES if "documents" in case]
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


def _resolver(documents):
    """Core retrieves what the JavaScript host passes, here from a scripted server."""
    raw = {uri: json.dumps(document).encode() for uri, document in documents.items()}

    async def respond(request):
        return httpx.Response(200, content=raw[str(request.url)])

    policy = ExternalCatalogConfig(
        allowed_hosts=["s.test"],
        allowed_endpoints=list(raw),
        integrity_pins={uri: hashlib.sha256(body).hexdigest() for uri, body in raw.items()},
    )
    http = HttpClient(transport=httpx.MockTransport(respond))
    return ExternalCatalogResolver({}, resource_policies={"schemas": policy}, http=http)


@pytest.mark.asyncio
async def test_shared_schema_documents_give_core_s_results():
    assert len(RESOURCE_CASES) == 113
    catalog = FunctionCatalog()
    executor = WorkflowExecutor(catalog)
    for index, case in enumerate(RESOURCE_CASES):
        resolver = _resolver(case["documents"])
        schema = (
            {"resource": {"endpoint": case["resource"]}}
            if "resource" in case
            else {"document": case["schema"]}
        )
        definition = {
            "document": DOCUMENT,
            "input": {"schema": schema},
            "do": [{"t": {"set": {"ok": True}}}],
        }
        options = {
            "resolver": resolver,
            "catalog": catalog,
            "trusted_catalogs": resolver.policies,
        }
        if "refused" in case:
            with pytest.raises(WorkflowSemanticError) as refused:
                await resolve_and_compile_workflow(definition, **options)
            assert refused.value.message == case["refused"], f"case {index}"
            assert refused.value.details["reference"] == case["reference"], f"case {index}"
            continue
        plan = await resolve_and_compile_workflow(definition, **options)
        state = SimpleNamespace(metadata={"_schema_registry": schema_registry(plan.resources)})
        violation = None
        try:
            executor._validate_data_schema(
                plan.execution_source["input"], case["value"], "data", state
            )
        except WorkflowSemanticError as error:
            violation = {key: error.details[key] for key in ("path", "validator")}
        assert violation == case["violation"], f"case {index}"
