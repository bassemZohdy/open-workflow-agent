"""Clients announce the version of the release that contains them."""

import re
from pathlib import Path

from open_workflow_agent import __version__

ROOT = Path(__file__).resolve().parents[2]


def test_javascript_mcp_client_announces_the_release_version() -> None:
    source = (ROOT / "engines/langgraph-js/src/mcp-call.ts").read_text(encoding="utf-8")
    assert re.findall(r'name: "open-workflow-agent", version: "([^"]+)"', source) == [__version__]


def test_shared_fixtures_expect_the_release_version() -> None:
    found = {
        path.name: set(
            re.findall(
                r'"name": "open-workflow-agent", "version": "(\d[^"]*)"',
                path.read_text(encoding="utf-8"),
            )
        )
        for path in (ROOT / "tests/fixtures").glob("*.json")
    }
    announced = {name: versions for name, versions in found.items() if versions}
    assert "javascript-mcp-call.json" in announced
    assert set().union(*announced.values()) == {__version__}, announced
