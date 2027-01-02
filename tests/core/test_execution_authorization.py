"""Independent original authority and finite action audits on real common stores."""

from __future__ import annotations

import json
import os
import time
from dataclasses import replace
from uuid import uuid4

import pytest
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.effects import (
    EffectIdentity,
    EffectReceipt,
    ReceiptDependency,
    effect_request_digest,
)
from open_workflow_agent.errors import InvocationStateConflict, OwaError, WorkflowExecutionError
from open_workflow_agent.execution_authority import ExecutionAuthority, authority_scope
from open_workflow_agent.execution_authorization import (
    AuthorizationOutcomeUnavailable,
    ExecutionAuthorizationStore,
    authority_identity,
    verify_authorized_business_snapshot,
    verify_execution_authorization_business_receipt,
)
from open_workflow_agent.recovery_definitions import PROFILE, RecoveryDefinitionArchive
from open_workflow_agent.security import ExecutionAuthorizationConfig, Principal
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow


@pytest.fixture(params=["sqlite", "postgresql"])
def authority_tree(tmp_path, request):
    datasource = os.getenv("OWA_TEST_POSTGRES_URL") if request.param == "postgresql" else None
    if request.param == "postgresql" and not datasource:
        pytest.skip("OWA_TEST_POSTGRES_URL is not configured")
    config = RuntimeConfig.model_validate(
        {
            "persistence": {"datasource": datasource},
            "security": {
                "profiles": {
                    "ingress": {
                        "type": "bearer",
                        "token": {"from_env": "OWA_AUTHORITY_UNUSED"},
                        "principal": "alice",
                        "roles": ["operator"],
                        "scopes": ["execute"],
                        "audience": ["runtime"],
                    }
                }
            },
            "execution_authorization": {
                "enabled": True,
                "id": "fixture",
                "version": "1",
                "policy": {
                    "rules": [
                        {
                            "actions": ["protocol.call", "tool.invoke"],
                            "resources": ["http:https://peer.test/action", "safe-tool"],
                            "roles": ["operator"],
                            "scopes": ["execute"],
                            "audience": ["runtime"],
                        }
                    ]
                },
            },
        }
    )
    services = RuntimeServices(
        config, model=FakeModel(), database_root=None if datasource else tmp_path
    )
    assert services.effect_journal.connection.kind == request.param
    archive = RecoveryDefinitionArchive(
        services.effect_journal,
        services.invocations,
        profile_provider=lambda engine: {
            "profile": PROFILE,
            "engine": engine,
            "backend": request.param,
            "continuation_supported": True,
        },
    )
    store = ExecutionAuthorizationStore(
        services.effect_journal,
        services.invocations,
        archive,
        config_provider=lambda: config.execution_authorization,
        security_provider=lambda: config.security,
    )
    archive.admission_participant = store.admission_participant
    archive.authority_expectation = store.expected_authority_digest
    archive.authority_verifier = store.verify_invocation
    services.effect_journal._execution_authorization_seal = store.seal_business
    services.effect_journal._execution_authorization_intent = store.seal_intent
    plan = compile_workflow(
        {
            "document": {
                "dsl": "1.0.3",
                "namespace": "test",
                "name": "authority-" + uuid4().hex,
                "version": "1.0.0",
            },
            "do": [
                {
                    "action": {
                        "call": "http",
                        "with": {"method": "POST", "endpoint": "https://peer.test/action"},
                    }
                }
            ],
        }
    )
    handle = services.invocations.create(
        engine="reference",
        session_id=None,
        user_id="correlation-only",
        owner_principal="alice",
        workflow_name=plan.name,
        workflow_version=plan.version,
        workflow_fingerprint=plan.fingerprint,
    )
    authority = ExecutionAuthority(
        Principal("alice", frozenset({"operator"}), frozenset({"execute"}), frozenset({"runtime"})),
        "ingress",
    )
    lease = services.execution_ownership.acquire(handle, seconds=300)
    handle._execution_lease = lease
    identity = EffectIdentity(
        handle.invocation_id, plan.fingerprint, "/do/0/action", (("/do/0/action", 1),), "call:http"
    )
    services._authority_fixture_invocations = [handle.invocation_id]
    services._authority_fixture_schedules = []
    try:
        yield services, archive, store, plan, handle, authority, identity
    finally:
        try:
            services.execution_ownership.release(lease)
        except InvocationStateConflict:
            pass  # The expiry/takeover cases already deliberately released this generation.
        # Keep corrupt proof evidence, but settle only this fixture's queued
        # work so a later PostgreSQL dispatcher cannot claim its schedule.
        for invocation_id in services._authority_fixture_invocations:
            current = services.invocations.get(invocation_id)
            if current is not None and current.status not in {"completed", "faulted", "cancelled"}:
                services.invocations.cancel_authoritatively(
                    current,
                    error={
                        "code": "invocation_cancelled",
                        "message": "fixture cleanup",
                        "details": {},
                    },
                )
        for schedule_id in services._authority_fixture_schedules:
            connection = services.schedules.connection
            row = connection.execute(
                "SELECT payload FROM schedules WHERE schedule_id=?", (schedule_id,)
            ).fetchone()
            if row is not None:
                value = json.loads(row[0])
                value["status"] = "cancelled"
                connection.execute(
                    "UPDATE schedules SET payload=?,status='cancelled',lease_until=NULL "
                    "WHERE schedule_id=?",
                    (json.dumps(value), schedule_id),
                )
                connection.execute(
                    "UPDATE schedule_slots SET state='cancelled',owner='',lease_until=NULL "
                    "WHERE schedule_id=?",
                    (schedule_id,),
                )
                connection.commit()
        services.close()


def _admit(tree, value=None, *, reserved=False):
    _, archive, store, plan, handle, authority, _ = tree
    if reserved:
        store.reserve_invocation(handle, authority, input_data=value)
    with authority_scope(authority):
        archive.admit(plan, handle, value, execution_lease=handle._execution_lease)


def _decision(tree, *, action="protocol.call", resource="http:https://peer.test/action"):
    _, _, store, _, handle, _, identity = tree
    return store.authorize(
        handle,
        identity,
        action,
        resource,
        effect_request_digest("permission", [action, resource]),
        execution_lease=handle._execution_lease,
    )


def _finish(tree, output):
    services, _, _, _, handle, _, identity = tree
    services.effect_journal.begin(
        identity,
        effect_request_digest("http", {"original": True}),
        "first",
        execution_lease=handle._execution_lease,
    )
    return services.effect_journal.finish_owned(
        identity, "first", output=output, execution_lease=handle._execution_lease
    )


def _snapshot(tree):
    services, _, _, _, handle, _, _ = tree
    connection = services.effect_journal.connection
    rows = tuple(
        (
            table,
            tuple(
                connection.execute(
                    f"SELECT * FROM {table} WHERE {column}=? ORDER BY 1", (handle.invocation_id,)
                ).fetchall()
            ),
        )
        for table, column in [
            ("execution_authorities", "invocation_id"),
            ("recovery_invocation_definitions", "invocation_id"),
            ("invocation_inputs", "invocation_id"),
            ("invocation_ownership", "invocation_id"),
            ("execution_authorization_decisions", "invocation_id"),
            ("execution_authorization_outcomes", "invocation_id"),
            ("execution_authorization_intents", "invocation_id"),
            ("workflow_effect_invocations", "invocation_id"),
        ]
    )
    receipts = tuple(
        connection.execute(
            "SELECT e.* FROM workflow_effects e JOIN workflow_effect_invocations i "
            "ON i.identity=e.identity WHERE i.invocation_id=? ORDER BY e.identity",
            (handle.invocation_id,),
        ).fetchall()
    )
    candidates = tuple(
        connection.execute(
            "SELECT * FROM execution_authority_candidates WHERE candidate_key=?",
            ("invocation:" + handle.invocation_id,),
        ).fetchall()
    )
    return rows, receipts, candidates


@pytest.mark.parametrize("original", [None, {"original": [1, False]}], ids=["null", "value"])
def test_actual_claims_and_original_input_remain_immutable_after_ingress_scope_ends(
    authority_tree, original
):
    _, archive, store, _, handle, authority, _ = authority_tree
    _admit(authority_tree, original, reserved=True)
    before = _snapshot(authority_tree)
    with authority_scope(ExecutionAuthority(Principal("bob"), "untrusted")):
        assert store.verify_invocation(handle) == authority
        assert archive.resolve(handle).fingerprint == handle.workflow_fingerprint
    assert store.authority_receipt(handle).receipt.status == "completed"
    assert _snapshot(authority_tree) == before


@pytest.mark.parametrize(
    "output", [None, {"value": "done"}, "x" * 300_000], ids=["null", "value", "large-valid"]
)
def test_known_business_outcome_is_sealed_with_exact_permission_dependencies(
    authority_tree, output
):
    services, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    first = _decision(authority_tree)
    second = _decision(authority_tree, action="tool.invoke", resource="safe-tool")
    receipt = _finish(authority_tree, output)
    assert receipt.status == "completed" and receipt.output == output
    assert first.identity != second.identity and store.has_protected_business(identity)
    before = _snapshot(authority_tree)
    ReceiptDependency.capture(identity, receipt).verify(services.effect_journal)
    assert store.verify_invocation(handle).principal.identity == "alice"
    assert _snapshot(authority_tree) == before and services.model.calls == []


@pytest.mark.parametrize(
    "corruption",
    [
        "authority",
        "authority-receipt",
        "authority-index",
        "candidate",
        "binding-marker",
        "all-authority",
    ],
    ids=["authority", "receipt", "index", "candidate", "marker", "all"],
)
def test_missing_original_authority_never_adopts_current_ingress(authority_tree, corruption):
    services, archive, store, _, handle, authority, _ = authority_tree
    _admit(authority_tree, reserved=True)
    connection = services.effect_journal.connection
    key = authority_identity(handle).key
    if corruption in {"authority", "all-authority"}:
        connection.execute(
            "DELETE FROM execution_authorities WHERE invocation_id=?", (handle.invocation_id,)
        )
    if corruption in {"candidate", "all-authority"}:
        connection.execute(
            "DELETE FROM execution_authority_candidates WHERE candidate_key=?",
            ("invocation:" + handle.invocation_id,),
        )
    if corruption in {"authority-receipt", "all-authority"}:
        connection.execute("DELETE FROM workflow_effects WHERE identity=?", (key,))
    if corruption in {"authority-index", "all-authority"}:
        connection.execute("DELETE FROM workflow_effect_invocations WHERE identity=?", (key,))
    if corruption == "binding-marker":
        row = connection.execute(
            "SELECT payload FROM recovery_invocation_definitions WHERE invocation_id=?",
            (handle.invocation_id,),
        ).fetchone()
        value = json.loads(row[0])
        value.pop("execution_authority_digest")
        connection.execute(
            "UPDATE recovery_invocation_definitions SET payload=? WHERE invocation_id=?",
            (json.dumps(value), handle.invocation_id),
        )
    connection.commit()
    before = _snapshot(authority_tree)
    with authority_scope(authority), pytest.raises(OwaError):
        archive.resolve(handle)
    with pytest.raises(OwaError):
        store.verify_invocation(handle)
    assert _snapshot(authority_tree) == before and services.model.calls == []


@pytest.mark.parametrize(
    "corruption",
    [
        "decision",
        "decision-receipt",
        "decision-index",
        "seal",
        "seal-receipt",
        "business",
        "request",
        "business-and-index",
    ],
    ids=[
        "decision",
        "receipt",
        "index",
        "seal",
        "seal-receipt",
        "business",
        "request",
        "business-and-index",
    ],
)
def test_known_native_business_dependency_rejects_omitted_or_changed_audit_evidence(
    authority_tree, corruption
):
    services, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    decision = _decision(authority_tree)
    receipt = _finish(authority_tree, {"original": True})
    connection = services.effect_journal.connection
    if corruption == "decision":
        connection.execute(
            "DELETE FROM execution_authorization_decisions WHERE decision_key=?",
            (decision.identity.key,),
        )
    elif corruption in {"decision-receipt", "decision-index"}:
        table = (
            "workflow_effects"
            if corruption == "decision-receipt"
            else "workflow_effect_invocations"
        )
        connection.execute(f"DELETE FROM {table} WHERE identity=?", (decision.identity.key,))
    elif corruption == "seal":
        connection.execute(
            "DELETE FROM execution_authorization_outcomes WHERE business_key=?", (identity.key,)
        )
    elif corruption == "seal-receipt":
        connection.execute(
            "DELETE FROM workflow_effects WHERE identity=?",
            (replace(identity, operation="policy:execution-authorization-seal:v1").key,),
        )
    elif corruption == "business":
        connection.execute(
            "UPDATE workflow_effects SET payload=? WHERE identity=?", ("{}", identity.key)
        )
    elif corruption == "business-and-index":
        connection.execute("DELETE FROM workflow_effects WHERE identity=?", (identity.key,))
        connection.execute(
            "DELETE FROM workflow_effect_invocations WHERE identity=?", (identity.key,)
        )
    else:
        # Change a still-well-formed decision and its completed policy receipt.
        # The independently retained business seal must detect the changed
        # permission dependency even when the native lane has only business.
        import open_workflow_agent.execution_authorization as module
        from open_workflow_agent.effects import _receipt_payload

        row = connection.execute(
            "SELECT payload FROM execution_authorization_decisions WHERE decision_key=?",
            (decision.identity.key,),
        ).fetchone()
        value = json.loads(row[0])
        value["request_digest"] = "f" * 64
        connection.execute(
            "UPDATE execution_authorization_decisions SET payload=?,digest=? WHERE decision_key=?",
            (module._encoded(value), module._digest(value), decision.identity.key),
        )
        connection.execute(
            "UPDATE workflow_effects SET payload=? WHERE identity=?",
            (json.dumps(_receipt_payload(module._decision_receipt(value))), decision.identity.key),
        )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        ReceiptDependency.capture(identity, receipt).verify(services.effect_journal)
    with pytest.raises(OwaError):
        store.verify_invocation(handle)
    assert _snapshot(authority_tree) == before


@pytest.mark.parametrize(
    "change", ["profile-claims", "policy-version", "policy-disabled", "policy-rule"]
)
def test_current_trust_revocation_rejects_before_lease_or_action_mutation(authority_tree, change):
    services, archive, store, _, handle, _, _ = authority_tree
    _admit(authority_tree)
    if change == "profile-claims":
        services.config.security.profiles["ingress"].roles = ["other"]
    else:
        value = services.config.execution_authorization.model_dump(mode="json")
        if change == "policy-version":
            value["version"] = "2"
        elif change == "policy-disabled":
            value["enabled"] = False
        else:
            value["policy"]["rules"] = []
        services.config.execution_authorization = ExecutionAuthorizationConfig.model_validate(value)
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        archive.resolve(handle)
    with pytest.raises(OwaError):
        _decision(authority_tree)
    assert _snapshot(authority_tree) == before and services.model.calls == []


def test_policyoff_authenticated_identity_keeps_legacy_late_known_reply_contract(authority_tree):
    services, _, store, _, handle, authority, identity = authority_tree
    services.config.execution_authorization.enabled = False
    _admit(authority_tree)
    assert store.verify_invocation(handle) == authority
    assert not store.has_protected_business(identity) and _decision(authority_tree) is None
    services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    services.execution_ownership.release(handle._execution_lease)
    receipt = services.effect_journal.finish(identity, "first", output=None)
    assert receipt.status == "completed"
    verify_execution_authorization_business_receipt(
        services.effect_journal.connection, services.invocations, identity, receipt
    )
    assert store.verify_invocation(handle) == authority


def test_action_decision_and_outcome_reject_stale_generation_without_adopting_intent(
    authority_tree,
):
    services, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    old = handle._execution_lease
    services.execution_ownership.release(old)
    takeover = services.execution_ownership.acquire(handle, seconds=300)
    before = _snapshot(authority_tree)
    try:
        with pytest.raises(InvocationStateConflict):
            _decision(authority_tree)
        with pytest.raises(InvocationStateConflict):
            services.effect_journal.finish_owned(
                identity, "first", output="late", execution_lease=old
            )
        assert services.effect_journal.get(identity).status == "pending"
        assert _snapshot(authority_tree) == before and takeover.generation > old.generation
    finally:
        services.execution_ownership.release(takeover)


def test_first_admission_failure_rolls_back_input_archive_authority_and_policy_receipts(
    authority_tree, monkeypatch
):
    services, archive, store, _, handle, _, _ = authority_tree
    before = _snapshot(authority_tree)
    original = store.admission_participant

    def fail_after_authority(*args):
        original(*args)
        raise RuntimeError("owned admission rollback")

    archive.admission_participant = fail_after_authority
    with pytest.raises((OwaError, RuntimeError)):
        _admit(authority_tree, {"original": True})
    assert _snapshot(authority_tree) == before
    assert not archive.has_binding(handle)
    assert services.model.calls == []


def test_oversize_postdispatch_outcome_keeps_original_pending_intent_and_no_audit_seal(
    authority_tree,
):
    services, _, _, _, handle, _, identity = authority_tree
    services.config.execution_authorization.max_business_receipt_bytes = 1024
    _admit(authority_tree)
    _decision(authority_tree)
    services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    before = _snapshot(authority_tree)
    with pytest.raises(AuthorizationOutcomeUnavailable):
        services.effect_journal.finish_owned(
            identity, "first", output="x" * 1024, execution_lease=handle._execution_lease
        )
    assert services.effect_journal.get(identity).status == "pending"
    assert _snapshot(authority_tree) == before


def test_exact_resource_denial_and_forged_principal_do_not_create_policy_evidence(authority_tree):
    _, _, store, _, handle, _, _ = authority_tree
    _admit(authority_tree)
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        _decision(authority_tree, resource="http:https://attacker.test/action")
    with pytest.raises(OwaError):
        store.authorize_request(
            ExecutionAuthority(Principal("alice", frozenset({"admin"})), "ingress"),
            "protocol.call",
            "http:https://peer.test/action",
        )
    assert _snapshot(authority_tree) == before


def test_action_request_and_invocation_reservation_reject_invalid_candidates(authority_tree):
    _, _, store, _, handle, authority, _ = authority_tree
    for action, resource in (("", "http:https://peer.test/action"), ("protocol.call", "")):
        with pytest.raises(OwaError) as invalid:
            store.authorize_request(authority, action, resource)
        assert invalid.value.details == {"reason": "action_resource_invalid"}

    with pytest.raises(OwaError) as denied:
        store.authorize_request(authority, "protocol.call", "http:https://blocked.test")
    assert denied.value.details == {"reason": "action_not_permitted"}

    with pytest.raises(OwaError) as wrong_owner:
        store.reserve_invocation(
            replace(handle, owner_principal="mallory"), authority, input_data={}
        )
    assert wrong_owner.value.details == {"reason": "authority_owner_mismatch"}

    store.reserve_invocation(handle, authority, input_data={})
    with pytest.raises(OwaError) as changed_candidate:
        store.reserve_invocation(handle, authority, input_data={"changed": True})
    assert changed_candidate.value.details == {"reason": "authority_candidate_changed"}

    _admit(authority_tree, {})
    with pytest.raises(OwaError) as after_admission:
        store.reserve_invocation(handle, authority, input_data={})
    assert after_admission.value.details == {"reason": "authority_candidate_after_admission"}


def test_authorization_rejects_malformed_request_digest_without_writing_evidence(authority_tree):
    _, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError) as malformed:
        store.authorize(
            handle,
            identity,
            "protocol.call",
            "http:https://peer.test/action",
            "not-a-sha256-digest",
            execution_lease=handle._execution_lease,
        )
    assert malformed.value.details == {"reason": "request_digest_invalid"}
    assert _snapshot(authority_tree) == before


@pytest.mark.parametrize(
    "damage",
    [
        None,
        "candidate-before-admission",
        "candidate-after-admission",
        "parent-proof",
        "child-input",
    ],
    ids=["valid", "candidate-initial", "candidate-history", "parent", "input"],
)
def test_real_child_reservation_retains_parent_authority_and_rejects_origin_deletion(
    authority_tree, damage
):
    services, archive, store, _, parent, authority, identity = authority_tree
    _admit(authority_tree)
    plan = compile_workflow(
        {
            "document": {
                "dsl": "1.0.3",
                "namespace": "test",
                "name": "child-" + uuid4().hex,
                "version": "1.0.0",
            },
            "do": [{"done": {"set": {"ok": True}}}],
        }
    )
    services.children.authority_participant = lambda child, root, lease: store.reserve_child(
        child, root, execution_lease=lease
    )
    child = services.children.reserve(
        replace(identity, operation="run:workflow"), parent, plan, None
    )
    services._authority_fixture_invocations.append(child.invocation_id)
    assert store.verify_invocation(child) == authority
    connection = services.effect_journal.connection
    if damage == "candidate-before-admission":
        connection.execute(
            "DELETE FROM execution_authority_candidates WHERE candidate_key=?",
            ("invocation:" + child.invocation_id,),
        )
        connection.commit()
        before = child._persisted_payload
        with authority_scope(authority), pytest.raises(OwaError):
            store.verify_invocation(child)
        assert services.invocations.get(child.invocation_id)._persisted_payload == before
        return
    lease = services.execution_ownership.acquire(child, seconds=300)
    try:
        archive.admit(plan, child, None, execution_lease=lease)
        if damage == "candidate-after-admission":
            connection.execute(
                "DELETE FROM execution_authority_candidates WHERE candidate_key=?",
                ("invocation:" + child.invocation_id,),
            )
        elif damage == "parent-proof":
            connection.execute(
                "DELETE FROM execution_authorities WHERE invocation_id=?", (parent.invocation_id,)
            )
        elif damage == "child-input":
            connection.execute(
                "DELETE FROM invocation_inputs WHERE invocation_id=?", (child.invocation_id,)
            )
        connection.commit()
        before = services.invocations.get(child.invocation_id)._persisted_payload
        if damage is not None:
            with authority_scope(authority), pytest.raises(OwaError):
                archive.resolve(child)
        else:
            assert store.verify_invocation(child) == authority
            assert archive.resolve(child).fingerprint == plan.fingerprint
        assert services.invocations.get(child.invocation_id)._persisted_payload == before
    finally:
        services.execution_ownership.release(lease)


@pytest.mark.parametrize(
    "damage",
    [None, "schedule-candidate", "slot-candidate", "original-input"],
    ids=["valid", "schedule-proof", "slot-proof", "input"],
)
def test_actual_schedule_transaction_preserves_authenticated_origin_without_ingress_context(
    authority_tree, damage
):
    services, archive, store, _, _, authority, _ = authority_tree
    schedule = services.schedules
    schedule.authority_expectation = store.expected_schedule_authority_digest
    schedule.authority_participant = lambda connection, record: store.reserve_schedule(
        record, commit=False, connection=connection
    )
    schedule.authority_verifier = lambda connection, record: store.reserved_schedule(
        record, connection=connection
    )
    schedule.invocation_authority_participant = lambda connection, record, handle, claim: (
        store.reserve_scheduled_invocation(handle, record, claim, connection=connection)
    )
    plan = compile_workflow(
        {
            "document": {
                "dsl": "1.0.3",
                "namespace": "test",
                "name": "scheduled-" + uuid4().hex,
                "version": "1.0.0",
            },
            "schedule": {"after": {"seconds": 1}},
            "do": [{"done": {"set": {"ok": True}}}],
        }
    )
    now = time.time()
    with authority_scope(authority):
        record = schedule.create(plan, None, now=now - 2, owner_principal="alice")
    services._authority_fixture_schedules.append(record.schedule_id)
    claimed = schedule.claim_due(now=now, schedule_id=record.schedule_id, lease_seconds=300)
    assert claimed is not None
    child = schedule.bind_invocation(claimed, engine="reference", now=now)
    services._authority_fixture_invocations.append(child.invocation_id)
    assert store.verify_invocation(child) == authority
    lease = services.execution_ownership.acquire(child, seconds=300)
    try:
        archive.admit(plan, child, None, execution_lease=lease)
        connection = services.effect_journal.connection
        if damage == "schedule-candidate":
            connection.execute(
                "DELETE FROM execution_authority_candidates WHERE candidate_key=?",
                ("schedule:" + record.schedule_id,),
            )
        elif damage == "slot-candidate":
            connection.execute(
                "DELETE FROM execution_authority_candidates WHERE candidate_key=?",
                ("invocation:" + child.invocation_id,),
            )
        elif damage == "original-input":
            connection.execute(
                "DELETE FROM invocation_inputs WHERE invocation_id=?", (child.invocation_id,)
            )
        connection.commit()
        before = services.invocations.get(child.invocation_id)._persisted_payload
        if damage is None:
            assert store.verify_invocation(child) == authority
            assert archive.resolve(child).fingerprint == plan.fingerprint
        else:
            with pytest.raises(OwaError):
                archive.resolve(child)
        assert services.invocations.get(child.invocation_id)._persisted_payload == before
    finally:
        services.execution_ownership.release(lease)


def test_schedule_marker_rejects_candidate_deletion_before_claim_even_policyoff(authority_tree):
    services, _, store, _, _, authority, _ = authority_tree
    services.config.execution_authorization.enabled = False
    schedule = services.schedules
    schedule.authority_expectation = store.expected_schedule_authority_digest
    schedule.authority_participant = lambda connection, record: store.reserve_schedule(
        record, commit=False, connection=connection
    )
    schedule.authority_verifier = lambda connection, record: store.reserved_schedule(
        record, connection=connection
    )
    plan = compile_workflow(
        {
            "document": {
                "dsl": "1.0.3",
                "namespace": "test",
                "name": "queued-" + uuid4().hex,
                "version": "1.0.0",
            },
            "schedule": {"after": {"seconds": 1}},
            "do": [{"done": {"set": {"ok": True}}}],
        }
    )
    now = time.time()
    with authority_scope(authority):
        record = schedule.create(plan, {}, now=now - 2, owner_principal="alice")
    services._authority_fixture_schedules.append(record.schedule_id)
    connection = schedule.connection
    connection.execute(
        "DELETE FROM execution_authority_candidates WHERE candidate_key=?",
        ("schedule:" + record.schedule_id,),
    )
    connection.commit()
    before = tuple(
        connection.execute(
            "SELECT * FROM schedule_slots WHERE schedule_id=?", (record.schedule_id,)
        ).fetchall()
    )
    with authority_scope(authority), pytest.raises(OwaError):
        schedule.claim_due(now=now, schedule_id=record.schedule_id)
    assert (
        tuple(
            connection.execute(
                "SELECT * FROM schedule_slots WHERE schedule_id=?", (record.schedule_id,)
            ).fetchall()
        )
        == before
    )


def test_outcome_seal_insertion_failure_rolls_back_seal_and_retains_pending_business(
    authority_tree, monkeypatch
):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    before = _snapshot(authority_tree)
    insert = module.insert_completed_receipt

    def fail_seal(connection, selected, receipt):
        insert(connection, selected, receipt)
        if selected.operation == module.SEAL_OPERATION:
            raise RuntimeError("seal insertion interrupted")

    monkeypatch.setattr(module, "insert_completed_receipt", fail_seal)
    with pytest.raises(OwaError):
        services.effect_journal.finish_owned(
            identity, "first", output={"known": True}, execution_lease=handle._execution_lease
        )
    assert (
        _snapshot(authority_tree) == before
        and services.effect_journal.get(identity).status == "pending"
    )


@pytest.mark.parametrize(
    "damage", [None, "authority", "decision"], ids=["valid", "authority", "decision"]
)
def test_independent_supervisor_snapshot_verification_is_select_only(
    authority_tree, monkeypatch, damage
):
    from open_workflow_agent.persistence import InvocationStore

    services, _, _, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    decision = _decision(authority_tree)
    receipt = _finish(authority_tree, None)
    connection = services.effect_journal.connection
    if damage == "authority":
        connection.execute(
            "DELETE FROM execution_authorities WHERE invocation_id=?", (handle.invocation_id,)
        )
    elif damage == "decision":
        connection.execute(
            "DELETE FROM execution_authorization_decisions WHERE decision_key=?",
            (decision.identity.key,),
        )
    connection.commit()
    before = _snapshot(authority_tree)
    execute = type(connection).execute
    statements = []

    def select_only(selected_connection, statement, parameters=()):
        assert statement.lstrip().upper().startswith("SELECT"), statement
        statements.append(statement)
        return execute(selected_connection, statement, parameters)

    def forbidden(*args, **kwargs):
        raise AssertionError("supervisor must not initialize invocation storage")

    monkeypatch.setattr(type(connection), "execute", select_only)
    monkeypatch.setattr(InvocationStore, "__init__", forbidden)
    if damage is None:
        verify_authorized_business_snapshot(connection, identity, receipt)
    else:
        with pytest.raises(OwaError):
            verify_authorized_business_snapshot(connection, identity, receipt)
    assert statements and _snapshot(authority_tree) == before and services.model.calls == []


@pytest.mark.parametrize(
    "table,column,key",
    [
        ("execution_authorities", "invocation_id", "invocation"),
        ("workflow_effect_invocations", "identity", "authority"),
    ],
    ids=["authority-row", "receipt-index"],
)
def test_oversize_independent_proof_is_rejected_without_mutation(
    authority_tree, table, column, key
):
    services, _, store, _, handle, _, _ = authority_tree
    _admit(authority_tree)
    connection = services.effect_journal.connection
    selected = handle.invocation_id if key == "invocation" else authority_identity(handle).key
    connection.execute(
        f"UPDATE {table} SET payload=? WHERE {column}=?", ('"' + "x" * 262_145 + '"', selected)
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        store.verify_invocation(handle)
    assert _snapshot(authority_tree) == before


@pytest.mark.parametrize(
    "damage",
    ["marker", "marker-receipt", "marker-index", "business-and-index"],
    ids=["marker", "receipt", "index", "business"],
)
def test_pending_business_original_intent_tombstone_prevents_reissue_after_deletion(
    authority_tree, damage
):
    import open_workflow_agent.execution_authorization as module

    services, archive, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    original = services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    connection = services.effect_journal.connection
    marker = module.intent_identity(identity)
    if damage == "marker":
        connection.execute(
            "DELETE FROM execution_authorization_intents WHERE business_key=?", (identity.key,)
        )
    elif damage == "marker-receipt":
        connection.execute("DELETE FROM workflow_effects WHERE identity=?", (marker.key,))
    elif damage == "marker-index":
        connection.execute(
            "DELETE FROM workflow_effect_invocations WHERE identity=?", (marker.key,)
        )
    else:
        connection.execute("DELETE FROM workflow_effects WHERE identity=?", (identity.key,))
        connection.execute(
            "DELETE FROM workflow_effect_invocations WHERE identity=?", (identity.key,)
        )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        archive.resolve(handle)
    with pytest.raises(OwaError):
        store.verify_invocation(handle)
    with pytest.raises(OwaError):
        services.effect_journal.begin(
            identity, original.request_digest, "second", execution_lease=handle._execution_lease
        )
    assert _snapshot(authority_tree) == before and services.model.calls == []


def test_intent_and_companion_failure_roll_back_before_business_dispatch(
    authority_tree, monkeypatch
):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    before = _snapshot(authority_tree)
    insert = module.insert_completed_receipt

    def fail_intent(connection, selected, receipt):
        insert(connection, selected, receipt)
        if selected.operation.startswith(module.INTENT_OPERATION + ":"):
            raise RuntimeError("intent companion interrupted")

    monkeypatch.setattr(module, "insert_completed_receipt", fail_intent)
    with pytest.raises(OwaError):
        services.effect_journal.begin(
            identity, "a" * 64, "first", execution_lease=handle._execution_lease
        )
    assert _snapshot(authority_tree) == before and services.effect_journal.get(identity) is None


def test_permission_before_intent_is_valid_but_missing_existing_marker_is_not_retrofitted(
    authority_tree,
):

    services, archive, store, _, handle, authority, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    assert services.effect_journal.get(identity) is None
    assert store.verify_invocation(handle) == authority
    archive.resolve(handle)
    original = services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    connection = services.effect_journal.connection
    connection.execute(
        "DELETE FROM execution_authorization_intents WHERE business_key=?", (identity.key,)
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        store.seal_intent(
            identity, original, execution_lease=handle._execution_lease, first_intent=False
        )
    assert _snapshot(authority_tree) == before


@pytest.mark.parametrize(
    "remaining",
    ["decision", "intent", "outcome", "authority-receipt", "intent-receipt", "seal-receipt"],
)
def test_removed_original_authority_cannot_be_downgraded_by_disabling_policy(
    authority_tree, remaining
):
    import open_workflow_agent.execution_authorization as module

    services, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    completed = _finish(authority_tree, {"known": True})
    connection = services.effect_journal.connection
    selected = {
        "authority-receipt": authority_identity(handle),
        "intent-receipt": module.intent_identity(identity),
        "seal-receipt": replace(identity, operation=module.SEAL_OPERATION),
    }.get(remaining)
    own_keys = [
        row[0]
        for row in connection.execute(
            "SELECT identity FROM workflow_effect_invocations WHERE invocation_id=?",
            (handle.invocation_id,),
        ).fetchall()
    ]
    for key in own_keys:
        if selected is None or key != selected.key:
            connection.execute("DELETE FROM workflow_effects WHERE identity=?", (key,))
    for table in (
        "execution_authorities",
        "execution_authorization_decisions",
        "execution_authorization_intents",
        "execution_authorization_outcomes",
        "recovery_invocation_definitions",
        "workflow_effect_invocations",
    ):
        if table == "execution_authorization_" + remaining + "s":
            continue
        connection.execute(f"DELETE FROM {table} WHERE invocation_id=?", (handle.invocation_id,))
    connection.execute(
        "DELETE FROM execution_authority_candidates WHERE candidate_key=?",
        ("invocation:" + handle.invocation_id,),
    )
    connection.commit()
    services.config.execution_authorization.enabled = False
    before = _snapshot(authority_tree)
    marker_before = (
        None
        if selected is None
        else connection.execute(
            "SELECT * FROM workflow_effects WHERE identity=?",
            (selected.key,),
        ).fetchall()
    )
    with pytest.raises(OwaError):
        store.seal_intent(identity, completed, execution_lease=handle._execution_lease)
    with pytest.raises(OwaError):
        store.seal_business(identity, completed, execution_lease=handle._execution_lease)
    if remaining in {"decision", "intent", "outcome", "authority-receipt"}:
        with pytest.raises(OwaError):
            store.verify_invocation(handle)
    if remaining == "authority-receipt":
        connection.execute("DELETE FROM invocations WHERE invocation_id=?", (handle.invocation_id,))
        connection.commit()
        with pytest.raises(OwaError):
            store.seal_intent(identity, completed, execution_lease=handle._execution_lease)
    assert _snapshot(authority_tree) == before and services.model.calls == []
    if selected is not None:
        assert (
            connection.execute(
                "SELECT * FROM workflow_effects WHERE identity=?", (selected.key,)
            ).fetchall()
            == marker_before
        )
    # Only fixture-owned orphan markers are removed so real PostgreSQL profiles
    # retain unrelated fixtures and cannot mistake this fault injection for work.
    for key in own_keys:
        connection.execute("DELETE FROM workflow_effects WHERE identity=?", (key,))
    connection.commit()


def test_decision_business_and_seal_receipt_verifiers_accept_original_persisted_evidence(
    authority_tree,
):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    decision = _decision(authority_tree)
    verify = module.verify_execution_authorization_receipt
    verify(
        services.effect_journal.connection,
        services.invocations,
        decision.identity,
        decision.receipt,
    )

    business = _finish(authority_tree, {"committed": True})
    module.verify_execution_authorization_business_receipt(
        services.effect_journal.connection, services.invocations, identity, business
    )
    seal_identity = replace(identity, operation=module.SEAL_OPERATION)
    seal = services.effect_journal.get(seal_identity)
    assert seal is not None and seal.status == "completed"
    module.verify_execution_authorization_seal_receipt(
        services.effect_journal.connection, services.invocations, seal_identity, seal
    )
    before = _snapshot(authority_tree)
    module.verify_execution_authorization_business_receipt(
        services.effect_journal.connection, services.invocations, identity, business
    )
    assert _snapshot(authority_tree) == before and services.model.calls == []


@pytest.mark.parametrize("evidence", ["decision", "seal"], ids=["decision", "seal"])
def test_decision_and_seal_receipt_verifiers_reject_changed_receipt_rows_without_side_effects(
    authority_tree, evidence
):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, _, _, identity = authority_tree
    _admit(authority_tree)
    decision = _decision(authority_tree)
    if evidence == "decision":
        selected = decision.identity
        receipt = decision.receipt
    else:
        _finish(authority_tree, {"committed": True})
        selected = replace(identity, operation=module.SEAL_OPERATION)
        receipt = services.effect_journal.get(selected)
        assert receipt is not None
    connection = services.effect_journal.connection
    connection.execute(
        "UPDATE workflow_effects SET payload=? WHERE identity=?",
        ("{}", selected.key),
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        if evidence == "decision":
            module.verify_execution_authorization_receipt(
                connection, services.invocations, selected, receipt
            )
        else:
            module.verify_execution_authorization_seal_receipt(
                connection, services.invocations, selected, receipt
            )
    assert _snapshot(authority_tree) == before and services.model.calls == []


def test_business_snapshot_checks_creator_and_exact_receipt_dependency(authority_tree):
    services, _, _, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    receipt = _finish(authority_tree, {"committed": True})
    creator = {
        name: getattr(handle, name)
        for name in (
            "invocation_id",
            "engine",
            "engine_execution_reference",
            "user_id",
            "session_id",
            "workflow_name",
            "workflow_version",
            "workflow_fingerprint",
            "owner_principal",
            "parent_invocation_id",
            "parent_task_reference",
        )
    }
    before = _snapshot(authority_tree)
    verify_authorized_business_snapshot(
        services.effect_journal.connection, identity, receipt, creator=creator
    )
    wrong_creator = dict(creator, owner_principal="mallory")
    with pytest.raises(OwaError):
        verify_authorized_business_snapshot(
            services.effect_journal.connection, identity, receipt, creator=wrong_creator
        )
    wrong_receipt = replace(receipt, output={"committed": False})
    with pytest.raises(OwaError):
        verify_authorized_business_snapshot(
            services.effect_journal.connection, identity, wrong_receipt, creator=creator
        )
    assert _snapshot(authority_tree) == before and services.model.calls == []


def test_repeated_pending_intent_is_idempotent_and_keeps_original_owner_and_snapshot(
    authority_tree,
):
    import open_workflow_agent.execution_authorization as module

    services, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    original = services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    before = _snapshot(authority_tree)
    repeated = services.effect_journal.begin(
        identity, "a" * 64, "retry", execution_lease=handle._execution_lease
    )
    assert repeated == original and repeated.owner == "first" and repeated.status == "pending"
    intent = store.seal_intent(
        identity,
        repeated,
        execution_lease=handle._execution_lease,
        first_intent=False,
    )
    assert intent is not None
    module.verify_execution_authorization_intent_receipt(
        services.effect_journal.connection, services.invocations, intent.identity, intent.receipt
    )
    assert _snapshot(authority_tree) == before and services.model.calls == []


def test_tampered_pending_intent_fails_closed_before_retry_or_dispatch(authority_tree):
    import open_workflow_agent.execution_authorization as module

    services, archive, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    original = services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    connection = services.effect_journal.connection
    row = connection.execute(
        "SELECT payload FROM execution_authorization_intents WHERE business_key=?",
        (identity.key,),
    ).fetchone()
    value = json.loads(row[0])
    value["pending_receipt"]["request_digest"] = "b" * 64
    connection.execute(
        "UPDATE execution_authorization_intents SET payload=?,digest=? WHERE business_key=?",
        (module._encoded(value), module._digest(value), identity.key),
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        archive.resolve(handle)
    with pytest.raises(WorkflowExecutionError):
        services.effect_journal.begin(
            identity, original.request_digest, "retry", execution_lease=handle._execution_lease
        )
    with pytest.raises(OwaError):
        store.seal_intent(
            identity,
            original,
            execution_lease=handle._execution_lease,
            first_intent=False,
        )
    assert _snapshot(authority_tree) == before and services.model.calls == []


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("principal", "mallory"),
        ("decision", "deny"),
        ("policy_id", "other"),
        ("policy_version", "2"),
        ("policy_digest", "0" * 64),
        ("policy_enforced", False),
        ("generation", 0),
        ("request_digest", "not-a-digest"),
        ("__missing_principal__", None),
        ("__extra_audit_claim__", None),
        ("action", ""),
        ("action", "x" * 129),
        ("action", "bad\naction"),
        ("action", 3),
        ("resource", ""),
        ("resource", "x" * 4097),
        ("resource", "bad\rresource"),
        ("resource", None),
        ("__rekeyed_pair__", None),
    ],
    ids=[
        "principal",
        "decision",
        "policy-id",
        "policy-version",
        "policy-digest",
        "policy-enabled",
        "generation",
        "request-digest",
        "missing-audit-field",
        "extra-audit-field",
        "empty-action",
        "oversize-action",
        "control-action",
        "typed-action",
        "empty-resource",
        "oversize-resource",
        "control-resource",
        "typed-resource",
        "rekeyed-authorized-pair",
    ],
)
def test_decision_reader_rejects_each_changed_audit_claim(authority_tree, field, value):
    """Well-formed row digests do not make altered authorization claims valid."""
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, _, _, _ = authority_tree
    _admit(authority_tree)
    decision = _decision(authority_tree)
    connection = services.effect_journal.connection
    row = connection.execute(
        "SELECT payload FROM execution_authorization_decisions WHERE decision_key=?",
        (decision.identity.key,),
    ).fetchone()
    saved = json.loads(row[0])
    if field == "request_digest":
        saved[field] = value
    elif field == "__missing_principal__":
        saved["audit"].pop("principal")
    elif field == "__extra_audit_claim__":
        saved["audit"]["unexpected"] = True
    elif field == "__rekeyed_pair__":
        saved["audit"]["action"] = "tool.invoke"
        saved["audit"]["resource"] = "safe-tool"
    else:
        saved["audit"][field] = value
    encoded = module._encoded(saved)
    connection.execute(
        "UPDATE execution_authorization_decisions SET payload=?,digest=? WHERE decision_key=?",
        (encoded, module._digest(saved), decision.identity.key),
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        module.verify_execution_authorization_receipt(
            connection, services.invocations, decision.identity, decision.receipt
        )
    assert _snapshot(authority_tree) == before and services.model.calls == []


@pytest.mark.parametrize(
    "dependency_edit", ["omit", "add", "duplicate"], ids=["omitted", "extra", "duplicate"]
)
def test_seal_verifier_requires_the_exact_sorted_permission_dependency_set(
    authority_tree, dependency_edit
):
    """A valid seal row digest cannot hide missing, extra, or duplicate decisions."""
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, _, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    _decision(authority_tree, action="tool.invoke", resource="safe-tool")
    receipt = _finish(authority_tree, {"committed": True})
    connection = services.effect_journal.connection
    row = connection.execute(
        "SELECT payload FROM execution_authorization_outcomes WHERE business_key=?",
        (identity.key,),
    ).fetchone()
    value = json.loads(row[0])
    if dependency_edit == "omit":
        value["decisions"].pop()
    elif dependency_edit == "add":
        value["decisions"].append({"key": "unrecorded-decision", "receipt_digest": "0" * 64})
    else:
        value["decisions"].append(dict(value["decisions"][0]))
    encoded = module._encoded(value)
    connection.execute(
        "UPDATE execution_authorization_outcomes SET payload=?,digest=? WHERE business_key=?",
        (encoded, module._digest(value), identity.key),
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        module.verify_execution_authorization_business_receipt(
            connection, services.invocations, identity, receipt
        )
    assert _snapshot(authority_tree) == before and services.model.calls == []


def test_outcome_seal_rejects_a_new_decision_added_after_business_completion(authority_tree):
    """The outcome seal freezes the action set as well as each action's receipt."""
    services, _, _, _, _, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    receipt = _finish(authority_tree, {"committed": True})
    _decision(authority_tree, action="tool.invoke", resource="safe-tool")
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        verify_execution_authorization_business_receipt(
            services.effect_journal.connection, services.invocations, identity, receipt
        )
    assert _snapshot(authority_tree) == before and services.model.calls == []


def test_lost_owner_cannot_reseal_pending_intent_or_finish_business(authority_tree):
    """A pending intent remains tied to its original owner fence after takeover."""
    services, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    pending = services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    old = handle._execution_lease
    services.execution_ownership.release(old)
    takeover = services.execution_ownership.acquire(handle, seconds=300)
    before = _snapshot(authority_tree)
    try:
        with pytest.raises(InvocationStateConflict):
            store.seal_intent(identity, pending, execution_lease=old, first_intent=False)
        with pytest.raises(InvocationStateConflict):
            services.effect_journal.finish_owned(
                identity, "first", output={"late": True}, execution_lease=old
            )
        assert services.effect_journal.get(identity) == pending
        assert _snapshot(authority_tree) == before and takeover.generation > old.generation
    finally:
        services.execution_ownership.release(takeover)


def test_current_takeover_can_finish_original_pending_intent_without_reissuing_it(authority_tree):
    """Recovery may complete a retained intent under its new lease without rewriting it."""
    services, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    pending = services.effect_journal.begin(
        identity, "a" * 64, "first", execution_lease=handle._execution_lease
    )
    old = handle._execution_lease
    intent_before = services.effect_journal.get(store.intent_receipt(identity).identity)
    services.execution_ownership.release(old)
    takeover = services.execution_ownership.acquire(handle, seconds=300)
    handle._execution_lease = takeover
    try:
        completed = services.effect_journal.finish_owned(
            identity, pending.owner, output={"recovered": True}, execution_lease=takeover
        )
        assert completed.status == "completed" and completed.output == {"recovered": True}
        assert services.effect_journal.get(store.intent_receipt(identity).identity) == intent_before
        verify_execution_authorization_business_receipt(
            services.effect_journal.connection, services.invocations, identity, completed
        )
    finally:
        services.execution_ownership.release(takeover)


def test_snapshot_verification_skips_legacy_business_without_authority_evidence(authority_tree):
    """Legacy records without any authority marker retain the no-op verification path."""
    services, _, _, _, _, _, identity = authority_tree
    legacy = replace(identity, operation="done:set")
    receipt = EffectReceipt("b" * 64, "legacy", status="completed", output={"ok": True})
    before = _snapshot(authority_tree)
    verify_authorized_business_snapshot(services.effect_journal.connection, legacy, receipt)
    assert _snapshot(authority_tree) == before


@pytest.mark.parametrize(
    "encoded",
    [
        '{"claim":1,"claim":2}',
        "not-json",
        '"oversize"',
    ],
    ids=["duplicate-field", "invalid-json", "oversize-record"],
)
def test_authority_record_parser_rejects_ambiguous_or_unbounded_records(encoded):
    import open_workflow_agent.execution_authorization as module

    limit = 8 if encoded == '"oversize"' else 100
    with pytest.raises(OwaError):
        module._parsed(encoded, limit=limit)


def test_authority_descriptor_rejects_untrusted_shape():
    import open_workflow_agent.execution_authorization as module

    with pytest.raises(OwaError):
        module._authority_descriptor({"principal": "forged"})


def test_record_digest_and_known_receipt_shape_are_verified_independently(authority_tree):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    receipt = _finish(authority_tree, {"known": True})
    connection = services.effect_journal.connection
    authority_key = handle.invocation_id
    connection.execute(
        "UPDATE execution_authorities SET digest=? WHERE invocation_id=?",
        ("0" * 64, authority_key),
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        module._record(connection, "execution_authorities", "invocation_id", authority_key)
    assert _snapshot(authority_tree) == before

    connection.execute(
        "UPDATE workflow_effects SET payload=? WHERE identity=?", ("{}", identity.key)
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        module._known_receipt(connection, identity)
    with pytest.raises(OwaError):
        module.verify_execution_authorization_business_receipt(
            connection, services.invocations, identity, receipt
        )
    assert _snapshot(authority_tree) == before


def test_authority_reader_rejects_cycles_and_wrong_receipt_identity(authority_tree):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, handle, _, _ = authority_tree
    _admit(authority_tree)
    with pytest.raises(OwaError):
        module._read_authority(
            services.effect_journal.connection,
            services.invocations,
            handle,
            ancestors=frozenset({handle.invocation_id}),
        )
    receipt = services.effect_journal.get(module.authority_identity(handle))
    assert receipt is not None
    wrong = replace(module.authority_identity(handle), operation="policy:wrong")
    with pytest.raises(OwaError):
        module.verify_execution_authority_receipt(
            services.effect_journal.connection, services.invocations, wrong, receipt
        )


def test_decision_reader_rejects_index_columns_that_disagree_with_the_signed_record(authority_tree):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, handle, _, _ = authority_tree
    _admit(authority_tree)
    decision = _decision(authority_tree)
    connection = services.effect_journal.connection
    connection.execute(
        "UPDATE execution_authorization_decisions SET fingerprint=? WHERE decision_key=?",
        ("0" * 64, decision.identity.key),
    )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        module.verify_execution_authorization_receipt(
            connection, services.invocations, decision.identity, decision.receipt
        )
    assert _snapshot(authority_tree) == before and handle.invocation_id


@pytest.mark.parametrize(
    "table", ["invocations", "execution_authorities"], ids=["invocations", "authority"]
)
def test_independent_snapshot_requires_its_minimum_storage_tables(
    authority_tree, monkeypatch, table
):
    import open_workflow_agent.execution_authorization as module

    services, _, _, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _decision(authority_tree)
    receipt = _finish(authority_tree, {"known": True})
    original = module._table_exists

    def selectively_missing(connection, selected):
        if selected == table:
            return False
        return original(connection, selected)

    monkeypatch.setattr(module, "_table_exists", selectively_missing)
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        verify_authorized_business_snapshot(services.effect_journal.connection, identity, receipt)
    assert _snapshot(authority_tree) == before and handle.invocation_id


def _finish_actions(tree, count):
    """Complete several independent protected actions of one invocation."""
    services, _, store, _, handle, _, identity = tree
    actions = []
    for number in range(1, count + 1):
        action = replace(identity, occurrence=(("/do/0/action", number),))
        request = effect_request_digest("permission", number)
        decision = store.authorize(
            handle,
            action,
            "protocol.call",
            "http:https://peer.test/action",
            request,
            execution_lease=handle._execution_lease,
        )
        assert decision is not None
        services.effect_journal.begin(
            action,
            effect_request_digest("http", number),
            "first",
            execution_lease=handle._execution_lease,
        )
        services.effect_journal.finish_owned(
            action, "first", output=number, execution_lease=handle._execution_lease
        )
        actions.append((action, decision.identity))
    return actions


def test_one_history_verification_reads_each_record_a_bounded_number_of_times(
    authority_tree, monkeypatch
):
    import open_workflow_agent.execution_authorization as module

    _, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    reads = []
    original = module._record

    def counted(connection, table, column, key):
        reads.append((table, key))
        return original(connection, table, column, key)

    _finish_actions(authority_tree, 3)
    monkeypatch.setattr(module, "_record", counted)
    assert store.verify_invocation(handle) is not None
    few = len(reads)
    monkeypatch.setattr(module, "_record", original)
    later = replace(identity, task_reference="/do/0/later")
    _finish_actions((*authority_tree[:6], later), 6)
    reads.clear()
    monkeypatch.setattr(module, "_record", counted)
    assert store.verify_invocation(handle) is not None
    decisions = [item for item in reads if item[0] == "execution_authorization_decisions"]
    assert len(decisions) == len(set(decisions)) == 9
    authorities = [item for item in reads if item[0] == "execution_authorities"]
    assert len(authorities) == 1
    # Three times the history costs at most three times the reads.
    assert len(reads) <= 3 * few


@pytest.mark.parametrize("evidence", ["decision", "intent", "outcome", "seal", "business"])
@pytest.mark.parametrize("damage", ["changed", "missing"])
def test_history_verification_rejects_damage_to_any_one_of_several_actions(
    authority_tree, evidence, damage
):
    import open_workflow_agent.execution_authorization as module

    services, _, store, _, handle, _, _ = authority_tree
    _admit(authority_tree)
    action, decision = _finish_actions(authority_tree, 3)[1]
    assert store.verify_invocation(handle) is not None
    table, column, key = {
        "decision": ("execution_authorization_decisions", "decision_key", decision.key),
        "intent": ("workflow_effects", "identity", module.intent_identity(action).key),
        "outcome": ("execution_authorization_outcomes", "business_key", action.key),
        "seal": (
            "workflow_effects",
            "identity",
            replace(action, operation=module.SEAL_OPERATION).key,
        ),
        "business": ("workflow_effects", "identity", action.key),
    }[evidence]
    connection = services.effect_journal.connection
    if damage == "missing":
        connection.execute(f"DELETE FROM {table} WHERE {column}=?", (key,))
    else:
        saved = connection.execute(
            f"SELECT payload FROM {table} WHERE {column}=?", (key,)
        ).fetchone()[0]
        value = json.loads(saved)
        field = "authority_digest" if "authority_digest" in value else "request_digest"
        value[field] = "0" * 64
        connection.execute(
            f"UPDATE {table} SET payload=? WHERE {column}=?", (json.dumps(value), key)
        )
    connection.commit()
    before = _snapshot(authority_tree)
    with pytest.raises(OwaError):
        store.verify_invocation(handle)
    assert _snapshot(authority_tree) == before


def test_a_record_added_during_a_history_verification_is_verified_on_its_own(
    authority_tree, monkeypatch
):
    import open_workflow_agent.execution_authorization as module

    _, _, store, _, handle, _, identity = authority_tree
    _admit(authority_tree)
    _finish_actions(authority_tree, 1)
    original = module._read_intent
    added = []

    def concurrent(*args, **kwargs):
        value = original(*args, **kwargs)
        if not added:
            added.append(True)
            other = (*authority_tree[:6], replace(identity, task_reference="/do/0/other"))
            _finish_actions(other, 1)
        return value

    monkeypatch.setattr(module, "_read_intent", concurrent)
    assert store.verify_invocation(handle) is not None
    assert added
