"""What `use.extensions` adds to the plan. Shared fixtures of T43 and T73-T78 cover what it does."""

import copy
import json

import httpx
import pytest
from open_workflow_agent.catalog import FunctionCatalog
from open_workflow_agent.config import ExternalCatalogConfig, SandboxConfig
from open_workflow_agent.errors import OwaError
from open_workflow_agent.external_catalog import ExternalCatalogResolver
from open_workflow_agent.protocols import HttpClient
from open_workflow_agent.sandbox.validation import compile_sandbox_workflow
from open_workflow_agent.task_extensions import EXTENSION_KEY
from open_workflow_agent.workflow import (
    compile_workflow,
    generate_default_workflow,
    resolve_and_compile_workflow,
)


def workflow(tasks, *, use=None, **extension):
    definition = generate_default_workflow()
    definition["use"] = {"extensions": [{"a/b": extension}], **(use or {})}
    definition["do"] = tasks
    return definition


def task(name, **fields):
    return {name: {"set": {"by": name}, **fields}}


def places(plan):
    return {
        item.execution_reference or item.reference: item.reference
        for scope in plan.scopes
        for item in scope.tasks
    }


def test_plan_has_a_scope_for_each_hook_and_source_stays_the_same():
    source = workflow(
        [task("x"), {"d": {"do": [task("y")]}}],
        extend="set",
        before=[task("b")],
        after=[{"g": {"do": [task("a")]}}],
    )
    unchanged = copy.deepcopy(source)
    plan = compile_workflow(source)
    extension = "/use/extensions/0/a~1b"
    hooks = {
        f"{place}/{suffix}": f"{extension}/{suffix}"
        for place in ("/do/0/x", "/do/1/d/do/0/y")
        for suffix in ("before/0/b", "after/0/g", "after/0/g/do/0/a")
    }
    own = ("/do/0/x", "/do/1/d", "/do/1/d/do/0/y")
    assert places(plan) == {**{place: place for place in own}, **hooks}
    assert source == unchanged == plan.source
    assert EXTENSION_KEY not in json.dumps(plan.execution_source)


def test_extension_changes_the_fingerprint():
    first = compile_workflow(workflow([task("x")], extend="set", before=[task("b")]))
    second = compile_workflow(workflow([task("x")], extend="set", before=[task("c")]))
    assert first.fingerprint != second.fingerprint


def test_hooks_use_named_components_of_the_workflow():
    use = {
        "timeouts": {"short": {"after": {"seconds": 1}}},
        "errors": {"no": {"type": "https://example.com/no", "status": 500}},
    }
    source = workflow(
        [task("x")],
        use=use,
        extend="set",
        before=[task("b", timeout="short"), {"r": {"raise": {"error": "no"}}}],
    )
    plan = compile_workflow(source)
    hook = next(scope for scope in plan.scopes if scope.reference == "/do/0/x/before")
    assert hook.tasks[0].definition["timeout"] == use["timeouts"]["short"]
    assert hook.tasks[1].definition["raise"]["error"] == use["errors"]["no"]
    source["use"]["extensions"][0]["a/b"]["before"][0]["b"]["timeout"] = "missing"
    with pytest.raises(OwaError) as refused:
        compile_workflow(source)
    assert refused.value.details == {"reference": "/use/extensions/0/a~1b/before/0/b/timeout"}


def test_hooks_cannot_run_what_the_deployment_does_not_allow():
    script = {"s": {"run": {"script": {"language": "python", "code": "print(1)"}}}}
    # Nothing is extended here, and the hook is refused all the same.
    source = workflow([task("x")], extend="wait", before=[script])
    with pytest.raises(OwaError) as refused:
        compile_workflow(source)
    assert refused.value.code == "unsupported_workflow_feature"
    sandbox = SandboxConfig(enabled=True)
    compile_sandbox_workflow(source, sandbox=sandbox)
    script["s"]["run"]["script"]["language"] = "javascript"
    with pytest.raises(OwaError) as refused:
        compile_sandbox_workflow(source, sandbox=sandbox)
    assert refused.value.details["reference"] == "/use/extensions/0/a~1b/before/0/s"


@pytest.mark.asyncio
async def test_catalog_function_in_a_hook_is_captured():
    fetched = []

    def answer(request):
        fetched.append(str(request.url))
        return httpx.Response(
            200, json={"call": "http", "with": {"method": "get", "endpoint": "https://api.test/"}}
        )

    policy = ExternalCatalogConfig(allowed_hosts=["catalog.test", "api.test"])
    resolver = ExternalCatalogResolver(
        {"trusted": policy}, http=HttpClient(transport=httpx.MockTransport(answer))
    )
    source = workflow(
        [task("x")],
        use={"catalogs": {"trusted": {"endpoint": "https://catalog.test/root"}}},
        extend="set",
        after=[{"log": {"call": "log:1.0.0@trusted"}}],
    )
    plan = await resolve_and_compile_workflow(
        source, trusted_catalogs=resolver.policies, resolver=resolver, catalog=FunctionCatalog()
    )
    assert fetched == ["https://catalog.test/root/functions/log/1.0.0/function.yaml"]
    assert "/do/0/x/after/0/log/call/log:1.0.0@trusted" in places(plan)
