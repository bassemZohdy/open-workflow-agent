"""The container start script must offer the packaged embedding model by the name it has."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

ENTRYPOINT = Path(__file__).parents[2] / "docker" / "entrypoint.sh"


def start(tmp_path: Path) -> Path:
    cache = tmp_path / "cache"
    script = tmp_path / "entrypoint.sh"
    script.write_text(
        ENTRYPOINT.read_text(encoding="utf-8")
        .replace("/tmp/fastembed", str(cache))
        .replace("/opt/models", str(tmp_path / "models")),
        encoding="utf-8",
    )
    done = subprocess.run(
        ["sh", str(script), "echo", "started"],
        check=True,
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert done.stdout == "started\n"
    return cache


@pytest.mark.parametrize("owner", ["Qdrant", "qdrant"])
def test_packaged_model_is_offered_under_its_own_name(tmp_path: Path, owner: str) -> None:
    name = f"models--{owner}--all-MiniLM-L6-v2-onnx"
    model = tmp_path / "models" / name
    model.mkdir(parents=True)
    (model / "marker").write_text("packaged", encoding="utf-8")
    for _restart in range(2):
        cache = start(tmp_path)
        assert [entry.name for entry in cache.iterdir()] == [name]
        assert (cache / name / "marker").read_text(encoding="utf-8") == "packaged"


def test_container_starts_without_a_packaged_model(tmp_path: Path) -> None:
    (tmp_path / "models").mkdir()
    assert list(start(tmp_path).iterdir()) == []
