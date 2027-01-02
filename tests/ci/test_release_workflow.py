from __future__ import annotations

import re
import tomllib
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).parents[2]
RELEASED_PACKAGES = (
    "core/pyproject.toml",
    "engines/adk/pyproject.toml",
    "engines/langgraph/pyproject.toml",
    "sandbox-controller/pyproject.toml",
    "kubernetes-sandbox-controller/pyproject.toml",
)


def _steps(job: dict[str, Any]) -> list[dict[str, Any]]:
    return [step for step in job["steps"] if isinstance(step, dict)]


def test_every_image_platform_is_scanned_before_any_publication() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    jobs = workflow["jobs"]
    preflight = jobs["preflight"]
    image_platforms = {
        (entry["image"], entry["platform"]) for entry in preflight["strategy"]["matrix"]["include"]
    }
    assert image_platforms == {
        (image, platform)
        for image in (
            "adk",
            "langgraph",
            "sandbox-controller",
            "kubernetes-sandbox-controller",
        )
        for platform in ("linux/amd64", "linux/arm64")
    }
    scan_steps = [
        step
        for step in _steps(preflight)
        if step.get("uses") == "aquasecurity/trivy-action@v0.36.0"
    ]
    builds = [
        step for step in _steps(preflight) if step.get("uses") == "docker/build-push-action@v7"
    ]
    assert len(builds) == 1
    assert len(scan_steps) == 1
    assert builds[0]["with"]["load"] is True
    assert builds[0]["with"]["platforms"] == "${{ matrix.platform }}"
    assert scan_steps[0]["with"]["image-ref"] == builds[0]["with"]["tags"]
    assert scan_steps[0]["with"]["exit-code"] == "1"
    assert scan_steps[0]["with"]["severity"] == "CRITICAL,HIGH"
    assert not any(step.get("with", {}).get("push") is True for step in _steps(preflight))
    for job_name in ("publish", "publish-controllers"):
        job = jobs[job_name]
        assert "preflight" in job["needs"]
        assert "needs.preflight.result == 'success'" in job["if"]


def test_release_waits_for_exact_head_companions_triggered_by_main_push() -> None:
    workflows = ROOT / ".github" / "workflows"
    release: dict[str, Any] = yaml.safe_load(
        (workflows / "release.yml").read_text(encoding="utf-8")
    )
    gate = next(step for step in _steps(release["jobs"]["prepare"]) if step.get("id") == "gate")
    assert "python -m ci.release_gate" in gate["run"]
    assert '--sha "$RELEASE_SHA"' in gate["run"]
    for name in (
        "external-sandbox-ci.yml",
        "postgres-ci.yml",
        "security.yml",
        "docs.yml",
    ):
        assert name in gate["run"]
        companion: dict[str, Any] = yaml.load(
            (workflows / name).read_text(encoding="utf-8"), Loader=yaml.BaseLoader
        )
        assert companion["on"]["push"]["branches"] == ["main"]
        assert "paths" not in companion["on"]["push"]


def test_formal_release_waits_for_runtime_and_controller_publication() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    release = workflow["jobs"]["github-release"]
    assert set(release["needs"]) == {"prepare", "publish", "publish-controllers", "release-record"}
    assert "needs.publish.result == 'success'" in release["if"]
    assert "needs.publish-controllers.result == 'success'" in release["if"]


def test_rolling_release_serializes_commits_and_skips_superseded_head() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    assert workflow["concurrency"] == {
        "group": "release-main",
        "queue": "max",
        "cancel-in-progress": False,
    }
    prepare = workflow["jobs"]["prepare"]
    steps = {step["id"]: step for step in _steps(prepare) if "id" in step}
    assert "git ls-remote origin refs/heads/main" in steps["initial_head"]["run"]
    assert "git ls-remote origin refs/heads/main" in steps["final_head"]["run"]
    assert "steps.initial_head.outputs.current_head == 'true'" in steps["gate"]["if"]
    assert "steps.gate.outputs.companions_ok == 'true'" in steps["final_head"]["if"]
    assert "steps.final_head.outputs.current_head == 'true'" in prepare["outputs"]["should_publish"]


def test_release_checks_versions_for_every_published_package() -> None:
    root_version = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"][
        "version"
    ]
    release: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    version_check = next(
        step for step in _steps(release["jobs"]["prepare"]) if step.get("id") == "release"
    )["run"]

    for package_path in RELEASED_PACKAGES:
        package = tomllib.loads((ROOT / package_path).read_text(encoding="utf-8"))
        assert package["project"]["version"] == root_version, package_path
        assert f"'{package_path}'" in version_check


def test_release_publishes_runtime_images_for_both_architectures() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    job = workflow["jobs"]["publish"]

    assert any(step.get("uses") == "docker/setup-qemu-action@v4" for step in _steps(job))
    published = [
        step["with"]
        for step in _steps(job)
        if step.get("uses") == "docker/build-push-action@v7"
        and step.get("with", {}).get("push") is True
    ]
    assert len(published) == 1
    assert set(published[0]["platforms"].split(",")) == {"linux/amd64", "linux/arm64"}


def test_release_publishes_controller_images_for_both_architectures() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    job = workflow["jobs"]["publish-controllers"]

    assert any(step.get("uses") == "docker/setup-qemu-action@v4" for step in _steps(job))
    published = [
        step["with"]
        for step in _steps(job)
        if step.get("uses") == "docker/build-push-action@v7"
        and step.get("with", {}).get("push") is True
    ]
    assert len(published) == 1
    assert set(published[0]["platforms"].split(",")) == {"linux/amd64", "linux/arm64"}


def test_every_published_image_carries_verified_source_version_and_revision() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    expected_labels = {
        "org.opencontainers.image.source=https://github.com/${{ github.repository }}",
        "org.opencontainers.image.version=${{ needs.prepare.outputs.version }}",
        "org.opencontainers.image.revision=${{ github.event.workflow_run.head_sha || github.sha }}",
    }

    for job_name in ("publish", "publish-controllers"):
        steps = _steps(workflow["jobs"][job_name])
        metadata = next(step for step in steps if step.get("uses") == "docker/metadata-action@v6")
        published_build = next(
            step
            for step in steps
            if step.get("uses") == "docker/build-push-action@v7"
            and step.get("with", {}).get("push") is True
        )
        labels = set(metadata["with"]["labels"].splitlines())
        assert expected_labels <= labels
        assert published_build["with"]["labels"] == "${{ steps.meta.outputs.labels }}"
        assert published_build["with"]["provenance"] == "mode=max"
        assert published_build["with"]["sbom"] is True


def test_controller_publication_reuses_the_preflight_cache_scopes() -> None:
    workflow: dict[str, Any] = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    )
    jobs = workflow["jobs"]
    preflight_scopes = {
        f"release-{entry['image']}-{entry['arch']}"
        for entry in jobs["preflight"]["strategy"]["matrix"]["include"]
        if entry["image"] in {"sandbox-controller", "kubernetes-sandbox-controller"}
    }
    publication = next(
        step
        for step in _steps(jobs["publish-controllers"])
        if step.get("uses") == "docker/build-push-action@v7"
        and step.get("with", {}).get("push") is True
    )
    publication_scopes = {
        f"release-{entry['cache_image']}-{architecture}"
        for entry in jobs["publish-controllers"]["strategy"]["matrix"]["include"]
        for architecture in ("amd64", "arm64")
    }
    assert publication_scopes == preflight_scopes
    assert "${{ matrix.cache_image }}" in publication["with"]["cache-from"]


def test_docker_controller_removes_unused_cli_plugins_from_base_paths() -> None:
    dockerfile = (ROOT / "docker" / "Dockerfile.sandbox-controller").read_text(encoding="utf-8")
    for plugin in ("docker-compose", "docker-buildx"):
        assert f"/usr/libexec/docker/cli-plugins/{plugin}" in dockerfile
        assert f"/usr/local/libexec/docker/cli-plugins/{plugin}" in dockerfile


def test_kubernetes_controller_removes_build_only_python_tooling() -> None:
    dockerfile = (ROOT / "docker" / "Dockerfile.kubernetes-sandbox-controller").read_text(
        encoding="utf-8"
    )

    assert "python -m pip uninstall -y pip setuptools" in dockerfile
    # A path that names one Python version removes nothing after a base image update.
    assert "/usr/local/lib/python3.*/ensurepip" in dockerfile
    assert re.search(r"/python3\.\d", dockerfile) is None
    # The build itself fails when a packaging tool is left in the final image.
    final = dockerfile.rpartition("\nFROM ")[2]
    cleanup, _, check = final.partition("/usr/local/lib/python3.*/ensurepip")
    assert "pip uninstall" in cleanup
    assert "find_spec" in check and "'pip', 'setuptools', 'ensurepip'" in check
