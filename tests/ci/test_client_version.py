"""Clients announce the version of the release that contains them."""

import json
import re
from pathlib import Path

from open_workflow_agent import __version__

ROOT = Path(__file__).resolve().parents[2]


def test_javascript_mcp_client_announces_the_release_version() -> None:
    source = (ROOT / "engines/langgraph-js/src/mcp-call.ts").read_text(encoding="utf-8")
    assert re.findall(r'name: "open-workflow-agent", version: "([^"]+)"', source) == [__version__]


def test_shared_mcp_fixtures_expect_the_release_version() -> None:
    text = (ROOT / "tests/fixtures/javascript-mcp-call.json").read_text(encoding="utf-8")
    json.loads(text)
    found = re.findall(r'"name": "open-workflow-agent", "version": "([^"]+)"', text)
    assert found and set(found) == {__version__}
