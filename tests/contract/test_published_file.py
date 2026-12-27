"""The reader of published evidence waits out a sharing conflict and nothing else."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from _published_file import published_json


def test_sharing_conflict_is_waited_out(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "ready.json"
    path.write_text('{"pid": 7}', encoding="utf-8")
    read, refusals = Path.read_text, iter([True, True])

    def shared(self: Path, *args: object, **kwargs: object) -> str:
        if next(refusals, False):
            raise PermissionError(13, "controlled sharing conflict")
        return read(self, encoding="utf-8")

    monkeypatch.setattr(Path, "read_text", shared)
    assert published_json(path) == {"pid": 7}


def test_lasting_refusal_missing_file_and_broken_json_fail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(FileNotFoundError):
        published_json(tmp_path / "missing.json")
    (tmp_path / "broken.json").write_text("{", encoding="utf-8")
    with pytest.raises(json.JSONDecodeError):
        published_json(tmp_path / "broken.json")

    def refused(self: Path, *args: object, **kwargs: object) -> str:
        raise PermissionError(13, "controlled refusal")

    monkeypatch.setattr(Path, "read_text", refused)
    with pytest.raises(PermissionError):
        published_json(tmp_path / "broken.json", timeout=0.05)
