"""The native memory profile must run its acceptance tests on both stores."""

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]


def test_postgres_job_runs_every_memory_test_on_both_stores():
    workflow = yaml.load(
        (ROOT / ".github/workflows/postgres-ci.yml").read_text(), Loader=yaml.BaseLoader
    )
    job = workflow["jobs"]["postgres-native-memory"]
    assert job["services"]["postgres"]["image"].startswith("pgvector/pgvector@sha256:")
    step = next(
        item
        for item in job["steps"]
        if item.get("name") == "Verify native memory profiles on both stores"
    )
    # A missing datasource skips a store, so the job names both and checks for skips.
    assert {"OWA_TEST_POSTGRES_URL", "OWA_TEST_VECTOR_POSTGRES_URL"} <= set(step["env"])
    command = step["run"]
    assert "--extra postgres" in command and "--extra sqlite" in command
    assert "--junitxml=" in command and 'c.find("skipped")' in command
    selected = [
        *sorted((ROOT / "tests/langgraph").glob("test_native_memory*.py")),
        ROOT / "tests/langgraph/test_langgraph_memory_admission.py",
        ROOT / "tests/core/test_bounded_memory.py",
        ROOT / "tests/core/test_memory_namespaces.py",
        ROOT / "tests/core/test_memory_read_observations.py",
        ROOT / "tests/core/test_memory_writes.py",
    ]
    assert len(selected) >= 17
    for path in selected:
        name = path.relative_to(ROOT).as_posix()
        assert f"../../{name} " in command, name
        assert name in workflow["on"]["pull_request"]["paths"], name
