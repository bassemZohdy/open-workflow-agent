"""The manifest check may repeat a failed schema download, but never an invalid manifest."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "ci/validate_manifests.sh"
DOWNLOAD = "failed validation: failed downloading schema at https://example.test/service.json"


@pytest.mark.parametrize(
    "results,status,attempts",
    [
        ([""], 0, 1),
        ([DOWNLOAD, DOWNLOAD, ""], 0, 3),
        ([DOWNLOAD] * 9, 1, 4),
        (["Service x is invalid", ""], 1, 1),
        ([DOWNLOAD, "Service x is invalid", ""], 1, 2),
    ],
)
def test_only_a_failed_schema_download_is_repeated(tmp_path, results, status, attempts):
    for number, text in enumerate(results, start=1):
        (tmp_path / f"result-{number}").write_text(text, encoding="utf-8")
    fake = tmp_path / "kubeconform"
    fake.write_text(
        "#!/usr/bin/env bash\n"
        f'cd "{tmp_path}"\n'
        'echo "$*" >> calls\n'
        'result="$(cat "result-$(wc -l < calls | tr -d " ")")"\n'
        'echo "$result"; [ -z "$result" ]\n',
        encoding="utf-8",
    )
    fake.chmod(0o755)
    finished = subprocess.run(
        ["bash", str(SCRIPT), "-skip", "Project", "deploy"],
        env={
            "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
            "OWA_SCHEMA_RETRY_DELAYS": "0 0 0",
        },
        capture_output=True,
        text=True,
        timeout=30,
    )
    calls = (tmp_path / "calls").read_text(encoding="utf-8").splitlines()
    assert (finished.returncode, len(calls)) == (status, attempts)
    assert all("-strict" in call and call.endswith("-skip Project deploy") for call in calls)
    assert results[attempts - 1] in finished.stdout
