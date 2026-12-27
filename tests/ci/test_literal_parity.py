"""Finite cross-runtime outcome evidence cannot be promoted by partial overlap."""

from __future__ import annotations

import copy
import json
import subprocess
import sys
from types import SimpleNamespace

import pytest
import yaml

from ci.literal_parity import (
    ENGINES,
    FIXTURES,
    MAX_REPORT_BYTES,
    ROOT,
    ParityError,
    aggregate,
    envelope,
    expected_records,
    read_report,
    sdk_versions,
    validate_literal_plan,
    validate_report,
)

SOURCE = "a" * 40


def test_unicode_fixture_is_read_as_utf8_and_keeps_its_json_scalar():
    record = next(record for record in expected_records() if record["id"] == "literal-object")
    assert record["output"]["values"][2] == "\u96ea"


def test_capture_cli_rejects_a_mislabelled_checkout_without_creating_output(tmp_path):
    output = tmp_path / "outcomes.json"
    result = subprocess.run(
        [
            sys.executable,
            "ci/literal_parity.py",
            "capture",
            "--engine",
            "adk",
            "--source-commit",
            SOURCE,
            "--output",
            str(output),
        ],
        capture_output=True,
        timeout=10,
    )
    assert result.returncode == 2 and b"evidence rejected" in result.stderr
    assert not output.exists()


def test_shared_outcome_job_requires_actual_all_three_source_matched_producers():
    from ci.literal_parity import ROOT

    workflow = yaml.load((ROOT / ".github/workflows/ci.yml").read_text(), Loader=yaml.BaseLoader)
    jobs = workflow["jobs"]
    parity = jobs["literal-outcome-parity"]
    assert set(parity["needs"]) == {"javascript-definition-validation", "engines"}
    for name in ("javascript-definition-validation", "engines", "literal-outcome-parity"):
        commands = "\n".join(step.get("run", "") for step in jobs[name]["steps"])
        assert '--source-commit "${{ github.sha }}"' in commands
        uploads = [
            step for step in jobs[name]["steps"] if step.get("uses") == "actions/upload-artifact@v7"
        ]
        assert any(
            step["with"].get("if-no-files-found") == "error"
            and "literal-outcome" in step["with"]["name"]
            for step in uploads
        )
    matrix = jobs["engines"]["strategy"]["matrix"]["include"]
    assert {row["engine"] for row in matrix} == {"adk", "langgraph"}


@pytest.mark.parametrize(
    "body",
    [
        {"call": "llm:1.0.0@default"},
        {"wait": {"seconds": 1}},
        {"emit": {"event": {"with": {"source": "https://example.test", "type": "x"}}}},
        {"raise": {"error": {"status": 400, "type": "https://e.test/a", "title": "${ .title }"}}},
    ],
)
def test_capture_admission_rejects_fixture_operations_that_could_leave_literal_profile(body):
    from open_workflow_agent.workflow import compile_workflow

    plan = compile_workflow(
        {
            "document": {
                "dsl": "1.0.3",
                "namespace": "tests",
                "name": "capture",
                "version": "1.0.0",
            },
            "do": [{"unsafe": body}],
        }
    )
    with pytest.raises(ParityError):
        validate_literal_plan(plan)


def javascript(records):
    # JSON.stringify(0.0) is "0".
    def number(text):
        return int(float(text)) if float(text).is_integer() else float(text)

    return json.loads(json.dumps(records), parse_float=number)


def reports():
    return [
        envelope(
            engine,
            SOURCE,
            sdk_versions()[engine],
            "24.16.0" if engine == "langgraph-js" else "3.12.15",
            javascript(expected_records()) if engine == "langgraph-js" else expected_records(),
        )
        for engine in sorted(ENGINES)
    ]


def test_whole_floats_are_compared_as_each_language_writes_them():
    for report in reports():
        python = report["engine"] != "langgraph-js"
        other = javascript(expected_records()) if python else expected_records()
        assert json.dumps(other) != json.dumps(report["records"])
        with pytest.raises(ParityError, match="records differ"):
            validate_report({**report, "records": other}, SOURCE)


def test_complete_synthetic_reports_compare_only_finite_public_outcomes():
    result = aggregate(reports(), SOURCE)
    assert result["case_count"] == 411 and result["engines"] == sorted(ENGINES)
    assert result["outcome_parity"] is True
    assert (
        result["public_identity_parity"]
        is result["durability_parity"]
        is result["full_conformance"]
        is False
    )
    assert "records" not in result


@pytest.mark.parametrize(
    "damage",
    [
        "missing",
        "duplicate_engine",
        "source",
        "sdk",
        "native",
        "fixture",
        "schema",
        "missing_case",
        "duplicate_case",
        "extra_field",
        "outcome",
        "fault_reference",
        "boolean_number",
        "nonfinite",
        "runtime",
    ],
)
def test_mixed_incomplete_or_mismatched_reports_fail_closed_without_raw_artifact_data(damage):
    values = copy.deepcopy(reports())
    if damage == "missing":
        values.pop()
    elif damage == "duplicate_engine":
        values[0] = copy.deepcopy(values[1])
    elif damage == "source":
        values[0]["source_commit"] = "b" * 40
    elif damage == "sdk":
        values[0]["sdk_version"] = "unqualified"
    elif damage == "native":
        values[0]["native"] = False
    elif damage == "fixture":
        values[0]["fixture_sha256"] = {}
    elif damage == "schema":
        values[0]["schema_sha256"] = "b" * 64
    elif damage == "missing_case":
        values[0]["records"].pop()
    elif damage == "duplicate_case":
        values[0]["records"][0] = copy.deepcopy(values[0]["records"][1])
    elif damage == "extra_field":
        values[0]["private"] = "PRIVATE-artifact-payload"
    elif damage == "outcome":
        values[0]["records"][0]["status"] = "waiting"
    elif damage == "fault_reference":
        fault = next(record for record in values[0]["records"] if record["status"] == "faulted")
        fault["error"]["details"]["instance"] = "/wrong/reference"
    elif damage == "boolean_number":
        record = next(record for record in values[0]["records"] if record["id"] == "literal-object")
        record["output"]["values"][1] = True
    elif damage == "nonfinite":
        values[0]["records"][0]["output"] = float("nan")
    else:
        values[0]["runtime_version"] = "PRIVATE-artifact-payload"
    with pytest.raises(ParityError) as caught:
        aggregate(values, SOURCE)
    assert "PRIVATE" not in str(caught.value)


def test_report_reader_rejects_oversized_empty_and_duplicate_json_before_comparison(tmp_path):
    path = tmp_path / "report.json"
    for content in (b"", b"x" * (MAX_REPORT_BYTES + 1), b'{"native":false,"native":true}'):
        path.write_bytes(content)
        with pytest.raises(ParityError):
            read_report(path)


def test_real_cli_persists_only_complete_matched_evidence_and_leaves_output_unchanged_on_failure(
    tmp_path,
):
    directory = tmp_path / "reports"
    directory.mkdir()
    paths = []
    for report in reports():
        path = directory / f"literal-outcomes-{report['engine']}.json"
        path.write_text(json.dumps(report), encoding="utf-8")
        paths.append(path)
    output = tmp_path / "parity.json"
    command = [
        sys.executable,
        "ci/literal_parity.py",
        "aggregate",
        "--source-commit",
        SOURCE,
        "--directory",
        str(directory),
        "--output",
        str(output),
    ]
    result = subprocess.run(command, capture_output=True, timeout=10)
    assert result.returncode == 0, result.stderr
    original = output.read_bytes()
    assert json.loads(original)["full_conformance"] is False
    paths[0].unlink()
    result = subprocess.run(command, capture_output=True, timeout=10)
    assert result.returncode == 2 and b"evidence rejected" in result.stderr
    assert output.read_bytes() == original


@pytest.mark.parametrize(
    "body",
    [
        {"set": {"value": "${ .a + 1 }"}},
        {"set": {"value": "${ error(.a) }"}},
        {"try": [{"inner": {"set": {"x": 1}}}], "catch": {"do": [{"r": {"set": {"y": 2}}}]}},
        {"fork": {"branches": [{"a": {"set": {"v": 1}}}, {"b": {"set": {"v": 2}}}]}},
        {"switch": [{"a": {"when": "${ .x > 0 }", "then": "continue"}}]},
        {"for": {"each": "n", "in": "${ .items }"}, "do": [{"s": {"set": {"v": "${ $n }"}}}]},
    ],
)
def test_capture_admission_accepts_the_sandboxed_control_flow_profile(body):
    from open_workflow_agent.workflow import compile_workflow

    plan = compile_workflow(
        {
            "document": {
                "dsl": "1.0.3",
                "namespace": "tests",
                "name": "capture",
                "version": "1.0.0",
            },
            "do": [{"safe": body}],
        }
    )
    validate_literal_plan(plan)


@pytest.mark.parametrize(
    "extra",
    [
        {"evaluate": {"mode": "loose"}},
        {"do": [{"a": {"call": "llm:1.0.0@default"}}]},
        {"use": {"functions": {"f": {"wait": {"seconds": 1}}}}, "do": [{"a": {"call": "f"}}]},
        {
            "use": {"functions": {"f": {"call": "llm:1.0.0@default"}}},
            "do": [{"a": {"call": "f"}}],
        },
        {
            "use": {"errors": {"e": {"type": "about:blank", "status": 400, "title": "${ .a }"}}},
            "do": [{"a": {"raise": {"error": "e"}}}],
        },
    ],
)
def test_capture_admission_rejects_workflow_fields_outside_the_literal_profile(extra):
    from open_workflow_agent.workflow import compile_workflow

    document = {"dsl": "1.0.3", "namespace": "tests", "name": "capture", "version": "1.0.0"}
    plan = compile_workflow({"document": document, "do": [{"a": {"set": {"n": 1}}}], **extra})
    with pytest.raises(ParityError):
        validate_literal_plan(plan)


@pytest.mark.parametrize("section", ["input", "output", "export"])
@pytest.mark.parametrize(
    "declaration",
    [
        {"schema": {"resource": {"endpoint": "https://example.test/schema"}}},
        {"schema": {"document": True, "resource": {"endpoint": "https://example.test/schema"}}},
        {"schema": {"document": True}, "other": 1},
    ],
)
def test_capture_admission_rejects_external_data_schemas(section, declaration):
    # Ordinary compilation already rejects these, so the capture guard is checked alone.
    task = SimpleNamespace(kind="set", definition={"set": {"n": 1}, section: declaration})
    plan = SimpleNamespace(
        source={"document": {}, "do": []}, scopes=[SimpleNamespace(tasks=[task])]
    )
    with pytest.raises(ParityError):
        validate_literal_plan(plan)


def test_capture_profile_accepts_every_shared_fixture():
    from open_workflow_agent.workflow import compile_workflow

    for filename in FIXTURES:
        for fixture in json.loads((ROOT / filename).read_text(encoding="utf-8")):
            document = {
                "dsl": "1.0.3",
                "namespace": "tests",
                "name": fixture["id"],
                "version": "1.0.0",
            }
            source = {"document": document, "do": fixture["tasks"], **fixture.get("workflow", {})}
            validate_literal_plan(compile_workflow(source))


def test_isolated_javascript_image_contains_every_fixture_its_tests_read():
    package = ROOT / "engines/langgraph-js"
    copied = (package / "Dockerfile.tests").read_text(encoding="utf-8")
    sources = "".join(path.read_text(encoding="utf-8") for path in (package / "test").glob("*.ts"))
    # Tests name a fixture by its path or only by its file name.
    fixtures = {
        path.name for path in (ROOT / "tests/fixtures").glob("*.json") if path.name in sources
    }
    assert {"javascript-data-schema.json", "javascript-native-streams.json"} <= fixtures
    assert sorted(name for name in fixtures if f"tests/fixtures/{name}" not in copied) == []
