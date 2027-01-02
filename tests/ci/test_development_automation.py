"""Development pauses preserve manual validation and fail-closed publication."""

import os
import subprocess
from pathlib import Path

import pytest
import yaml

WORKFLOWS = Path(__file__).resolve().parents[2] / ".github/workflows"


def test_every_validation_job_requires_manual_dispatch_or_explicit_ci_opt_in():
    expected = "github.event_name == 'workflow_dispatch' || vars.OWA_AUTOMATIC_CI == 'true'"
    for path in WORKFLOWS.glob("*.yml"):
        if path.name == "release.yml":
            continue
        workflow = yaml.load(path.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
        assert "workflow_dispatch" in workflow["on"], path.name
        for name, job in workflow["jobs"].items():
            condition = job.get("if", "")
            assert condition == expected or condition.startswith(f"({expected}) && ("), (
                path.name,
                name,
            )


def test_publication_opt_in_preserves_successful_main_push_requirement():
    workflow = yaml.load(
        (WORKFLOWS / "release.yml").read_text(encoding="utf-8"), Loader=yaml.BaseLoader
    )
    condition = workflow["jobs"]["prepare"]["if"]
    manual, _, automatic = condition.partition(" || ")
    assert manual == "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')"
    assert " || " not in automatic
    assert automatic.startswith("(vars.OWA_AUTOMATIC_RELEASES == 'true' &&")
    assert "vars.OWA_AUTOMATIC_CI == 'true' &&" in condition
    assert "github.event.workflow_run.conclusion == 'success'" in condition
    assert "github.event.workflow_run.event == 'push'" in condition
    assert "github.event.workflow_run.head_branch == 'main'" in condition


def _prepare_step(name: str) -> dict:
    workflow = yaml.load(
        (WORKFLOWS / "release.yml").read_text(encoding="utf-8"), Loader=yaml.BaseLoader
    )
    return next(step for step in workflow["jobs"]["prepare"]["steps"] if step.get("id") == name)


@pytest.mark.parametrize(
    ("event", "requested", "tag", "accepted"),
    [
        ("workflow_dispatch", "v1.2.3", "v1.2.3", True),
        ("workflow_dispatch", "v1.2.3", "", False),
        ("workflow_dispatch", "v1.2.3", "v1.2.4", False),
        ("workflow_dispatch", "", "", False),
        ("workflow_run", "", "", True),
        ("workflow_run", "", "v1.2.3", True),
    ],
)
def test_manual_publication_needs_the_release_tag_of_the_commit(event, requested, tag, accepted):
    workflow = yaml.load(
        (WORKFLOWS / "release.yml").read_text(encoding="utf-8"), Loader=yaml.BaseLoader
    )
    assert workflow["on"]["workflow_dispatch"]["inputs"]["tag"]["required"] == "true"
    step = _prepare_step("release")
    assert step["env"]["REQUESTED_TAG"] == "${{ inputs.tag }}"
    script = step["run"]
    start = script.index('if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]]')
    check = script[start : script.index("is_release=false")]
    result = subprocess.run(
        ["bash", "-euo", "pipefail", "-c", check],
        env={
            "PATH": os.environ["PATH"],
            "GITHUB_EVENT_NAME": event,
            "REQUESTED_TAG": requested,
            "tag": tag,
            "RELEASE_SHA": "0" * 40,
        },
        capture_output=True,
        timeout=30,
    )
    assert (result.returncode == 0) is accepted


@pytest.mark.parametrize("event", ["workflow_dispatch", "workflow_run"])
def test_manual_publication_also_requires_ci_at_the_exact_commit(event, tmp_path):
    fake = tmp_path / "python"
    fake.write_text('#!/bin/sh\necho "$@"\n', encoding="utf-8")
    fake.chmod(0o755)
    result = subprocess.run(
        ["bash", "-c", _prepare_step("gate")["run"]],
        env={
            "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_EVENT_NAME": event,
            "GITHUB_REPOSITORY": "owner/name",
            "GITHUB_OUTPUT": str(tmp_path / "output"),
            "RELEASE_SHA": "0" * 40,
        },
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    workflows = [word for word in result.stdout.split() if word.endswith(".yml")]
    companions = ["external-sandbox-ci.yml", "postgres-ci.yml", "security.yml", "docs.yml"]
    assert workflows == companions + (["ci.yml"] if event == "workflow_dispatch" else [])
