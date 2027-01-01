"""Native profiles that were not verified for workflows with ``use.extensions`` are refused."""

import pytest
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import UnsupportedWorkflowFeature
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

pytest.importorskip("langgraph.graph")
from open_workflow_agent_langgraph import LangGraphWorkflowEngine


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["langgraph.send", "langgraph.channels"])
async def test_unverified_native_extensions_are_refused(tmp_path, name):
    required = [{"name": name, "version": "1.0.0", "required": True}]
    document = {"dsl": "1.0.3", "namespace": "tests", "name": "both", "version": "1.0.0"}
    source = {
        "document": {**document, "metadata": {"owa": {"nativeExtensions": required}}},
        "do": [{"x": {"set": {"x": 1}}}],
    }
    extension = {"extend": "set", "before": [{"b": {"set": {"b": 1}}}]}
    engine = LangGraphWorkflowEngine()
    services = RuntimeServices(RuntimeConfig(), model=FakeModel(), database_root=tmp_path)
    await engine.initialize(services)
    try:
        engine._verify_workflow_capabilities(compile_workflow(source))
        with pytest.raises(UnsupportedWorkflowFeature) as refused:
            engine._verify_workflow_capabilities(
                compile_workflow({**source, "use": {"extensions": [{"log": extension}]}})
            )
        assert refused.value.details == {"extensions": [f"{name}@1.0.0"]}
    finally:
        await engine.shutdown()
        services.close()
