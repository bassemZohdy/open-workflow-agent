"""The separately published core package pins the same versions as the root package."""

from __future__ import annotations

import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _pins(path: Path) -> dict[str, dict[str, str]]:
    project = tomllib.loads(path.read_text(encoding="utf-8"))["project"]
    groups = {"dependencies": project["dependencies"], **project["optional-dependencies"]}
    result: dict[str, dict[str, str]] = {}
    for group, requirements in groups.items():
        pairs = [requirement.partition("==") for requirement in requirements]
        assert all(separator for _, separator, _ in pairs), group
        result[group] = {name: version for name, _, version in pairs}
    return result


def test_core_package_pins_match_the_root_package() -> None:
    root = _pins(ROOT / "pyproject.toml")
    core = _pins(ROOT / "core/pyproject.toml")
    # Only the root package installs the HTTP server.
    del root["dependencies"]["uvicorn"]
    assert core == root


def test_core_lock_settings_match_the_root_package() -> None:
    settings = [
        tomllib.loads((ROOT / name).read_text(encoding="utf-8"))["tool"]["uv"]
        for name in ("pyproject.toml", "core/pyproject.toml")
    ]
    assert settings[0] == settings[1]
