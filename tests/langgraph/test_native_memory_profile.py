"""The installed memory functions as one profile, across whole runtime restarts.

Every case configures a deployment and runs workflows. Only the passage of time and a
process exit are simulated below that boundary.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from open_workflow_agent.api import create_app
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import NativeMemoryBindingConfig
from open_workflow_agent.errors import OwaError
from open_workflow_agent.execution_authority import authority_scope
from open_workflow_agent.security import AuthorizationRule
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

pytest.importorskip("langgraph.store.base")
from open_workflow_agent_langgraph import LangGraphWorkflowEngine
from test_native_memory import authority, configuration
from test_native_memory_retention import expire, expiry

OPERATIONS = ("get", "put", "search", "delete", "sweep")
EXTENSION = {"name": "langgraph.memory", "version": "1.0.0", "required": True}


class Deployment:
    """One configured deployment whose runtime can stop and start again."""

    def __init__(self, config, root):
        self.config = config
        self.root = root
        self.services = None
        self.engine = None

    async def start(self):
        services = RuntimeServices(
            self.config.model_copy(deep=True), model=FakeModel(), database_root=self.root
        )
        engine = LangGraphWorkflowEngine()
        try:
            await engine.initialize(services)
        except BaseException:
            services.close()
            raise
        await engine._timer_dispatcher.stop()
        self.services, self.engine = services, engine

    async def stop(self):
        services, engine = self.services, self.engine
        self.services = self.engine = None
        if engine is not None:
            await engine.shutdown()
            services.close()

    async def restart(self):
        await self.stop()
        await self.start()

    def bind(self, **limits):
        current = self.config.memory.native[0]
        self.config.memory.native = [
            NativeMemoryBindingConfig(id="notes", collection=current.collection, **limits)
        ]

    def prepare(self, tasks, actor, session):
        plan = compile_workflow(
            document(tasks), enabled_function_calls=self.services.workflow_function_calls
        )
        handle = self.services.invocations.create(
            engine="langgraph",
            session_id=session or uuid4().hex,
            user_id=uuid4().hex,
            owner_principal=actor,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        return plan, handle

    async def run(self, tasks, actor="alice", session=None):
        plan, handle = self.prepare(tasks, actor, session)
        with authority_scope(authority(self.services, actor)):
            return await self.engine.invoke(plan, handle, {})

    async def output(self, tasks, actor="alice", session=None):
        result = await self.run(tasks, actor, session)
        assert result.status == "completed", result.error
        return result.output

    async def refused(self, tasks, actor="alice"):
        result = await self.run(tasks, actor)
        assert result.status == "faulted", result.output
        return result.error

    async def paused(self, tasks):
        """Run a workflow whose write the store refuses, and return its one open write."""
        result = await self.run(tasks)
        assert result.status == "waiting", result.error
        async with self.client() as client:
            response = await client.get(f"/v1/invocations/{result.invocation_id}/memory-writes")
        assert response.status_code == 200, response.text
        write = response.json()["writes"][-1]
        assert write["state"] == "dispatched"
        return result.invocation_id, write

    async def abandon(self, invocation_id, write):
        path = f"/v1/invocations/{invocation_id}"
        async with self.client() as client:
            resolved = await client.post(
                f"{path}/memory-writes/{write['operation_id']}/resolve",
                headers={"Idempotency-Key": "abandon"},
                json={
                    "request_digest": write["request_digest"],
                    "decision": "abandon_unknown",
                    "acknowledge_unknown": True,
                },
            )
            assert resolved.status_code == 200, resolved.text
            resumed = await client.post(f"{path}/resume", json={"input": None})
        assert resumed.status_code == 200, resumed.text
        return resumed.json()

    def client(self):
        app = create_app(config=self.services.config, services=self.services, engine=self.engine)
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app),
            base_url="http://test",
            headers={"Authorization": "Bearer profile-alice"},
        )

    def crash_after_first_write(self, tasks, handle, directory):
        """Run the invocation in a process that exits once its first write is committed."""
        parameters = directory / "worker.json"
        parameters.write_text(
            json.dumps(
                {
                    "config": self.config.model_dump(mode="json", exclude={"sandbox"}),
                    "root": None if self.root is None else str(self.root),
                    "invocation": handle.invocation_id,
                    "workflow": document(tasks),
                }
            )
        )
        worker = Path(__file__).with_name("native_memory_catalog_worker.py")
        completed = subprocess.run(
            [sys.executable, str(worker), str(parameters)],
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert completed.returncode == 0, completed.stderr

    def take_over(self, invocation_id):
        """The stopped process no longer holds the invocation."""
        connection = self.services.execution_ownership.connection
        connection.execute(
            "UPDATE invocation_ownership SET expires_at=1 WHERE invocation_id=?", (invocation_id,)
        )
        connection.commit()
        return self.services.invocations.get(invocation_id)


def call(operation, **arguments):
    return {"call": f"memory.{operation}:1.0.0@notes", "with": arguments}


def document(tasks):
    return {
        "document": {
            "dsl": "1.0.3",
            "namespace": "memory",
            "name": "profile",
            "version": "1.0.0",
            "metadata": {"owa": {"nativeExtensions": [EXTENSION]}},
        },
        "do": [{f"step{index}": task} for index, task in enumerate(tasks)],
    }


@pytest.fixture(params=["sqlite", "postgresql"])
async def deployment(request, tmp_path, monkeypatch):
    config = configuration()
    config.memory.native = [
        NativeMemoryBindingConfig(id="notes", collection="profile_" + uuid4().hex)
    ]
    config.server.api_security_profile = "actor-alice"
    for actor in ("alice", "bob"):
        monkeypatch.setenv("OWA_NATIVE_MEMORY_UNUSED_" + actor.upper(), "profile-" + actor)
    rule = config.execution_authorization.policy.rules[0]
    rule.actions.extend(["memory.add", "memory.delete"])
    rule.resources.extend(f"memory.{operation}:1.0.0@notes" for operation in OPERATIONS)
    config.execution_authorization.policy.rules.append(
        AuthorizationRule(
            actions=["memory.inspect", "memory.resolve", "invocations.resume"],
            resources=["*"],
            roles=["reader"],
            scopes=["memory"],
            audience=["runtime"],
        )
    )
    root = tmp_path
    if request.param == "postgresql":
        datasource = os.getenv("OWA_TEST_POSTGRES_URL")
        if not datasource:
            pytest.skip("OWA_TEST_POSTGRES_URL is not configured")
        config.persistence.datasource = datasource
        root = None
    selected = Deployment(config, root)
    try:
        yield selected
    finally:
        await selected.stop()


@pytest.mark.asyncio
async def test_records_outlive_their_workflow_runtime_and_session(deployment):
    await deployment.start()
    written = await deployment.output(
        [
            call("put", key="keep", value={"kind": "note", "text": "雪"}),
            call("put", key="drop", value={"kind": "note"}),
            call("put", key="other", value={"kind": "task"}),
            call("delete", key="drop"),
            call("search", filter={"kind": "note"}),
        ],
        session="first",
    )
    kept = {"items": [{"key": "keep", "value": {"kind": "note", "text": "雪"}}]}
    assert written == kept

    await deployment.restart()
    # Another session and another user label of the same principal reach the same records.
    assert await deployment.output([call("get", key="keep")], session="second") == {
        "value": {"kind": "note", "text": "雪"}
    }
    assert await deployment.output([call("get", key="drop")], session="third") == {"value": None}
    assert await deployment.output([call("search", filter={"kind": "note"})]) == kept
    # The same session label of another principal reaches none of them, and cannot remove them.
    assert await deployment.output(
        [call("delete", key="keep"), call("search")], "bob", "first"
    ) == {"items": []}
    assert await deployment.output([call("search", filter={"kind": "note"})]) == kept


@pytest.mark.asyncio
async def test_expiry_capacity_and_cleanup_work_together_after_a_restart(deployment):
    deployment.bind(max_records=2, retention_seconds=3600, cleanup_limit=1)
    await deployment.start()
    await deployment.output(
        [call("put", key="record", value={"v": 1}), call("put", key="second", value={"v": 2})]
    )
    full = [call("put", key="third", value={"v": 3})]
    first = await deployment.paused(full)
    # A full namespace belongs to one principal only.
    await deployment.output(full, "bob")

    await deployment.restart()
    provider = deployment.engine.native_memory.providers["notes"]
    await expire(provider, deployment.config.memory.native[0].collection)
    assert await deployment.output([call("get", key="record")]) == {"value": None}
    live = {"items": [{"key": "second", "value": {"v": 2}}]}
    assert await deployment.output([call("search")]) == live
    # An expired record still uses its place until a declared cleanup removes it.
    await deployment.paused(full)
    assert await deployment.output([call("search")]) == live
    assert await deployment.output([call("sweep"), *full, call("search")]) == {
        "items": [*live["items"], {"key": "third", "value": {"v": 3}}]
    }
    assert await deployment.output([call("search")], "bob") == {
        "items": [{"key": "third", "value": {"v": 3}}]
    }
    # The refused write is not sent again once there is space. Its owner gives it up.
    final = await deployment.abandon(*first)
    assert final["status"] == "faulted"
    assert final["error"]["details"]["outcome"] == "unknown"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changed", [{"max_records": 4}, {"max_value_bytes": 4096}, {"cleanup_limit": 2}]
)
async def test_changed_limits_do_not_adopt_an_existing_namespace(deployment, changed):
    await deployment.start()
    await deployment.output([call("put", key="keep", value={"v": 1})])
    await deployment.stop()

    original = deployment.config.memory.native[0]
    deployment.bind(**changed)
    await deployment.start()
    await deployment.paused([call("put", key="late", value={"v": 2})])

    await deployment.stop()
    deployment.config.memory.native = [original]
    await deployment.start()
    assert await deployment.output([call("search")]) == {
        "items": [{"key": "keep", "value": {"v": 1}}]
    }
    await deployment.output([call("put", key="late", value={"v": 2})])


@pytest.mark.asyncio
async def test_changed_retention_applies_only_to_later_writes(deployment):
    await deployment.start()
    await deployment.output([call("put", key="keep", value={"v": 1})])
    await deployment.stop()
    deployment.bind(retention_seconds=3600)
    await deployment.start()
    await deployment.output([call("put", key="record", value={"v": 2})])
    provider = deployment.engine.native_memory.providers["notes"]
    collection = deployment.config.memory.native[0].collection
    assert 3500 < float((await expiry(provider, collection))[2]) <= 3601
    await expire(provider, collection)
    assert await deployment.output([call("sweep"), call("search")]) == {
        "items": [{"key": "keep", "value": {"v": 1}}]
    }


@pytest.mark.asyncio
async def test_documented_bounds_accept_their_limit_and_refuse_one_more(deployment):
    deployment.bind(max_record_bytes=32, max_search_results=3)
    await deployment.start()
    exact = {"v": "x" * 24}
    assert len(json.dumps(exact, separators=(",", ":"))) == 32
    key = "k" * 128
    assert await deployment.output([call("put", key=key, value=exact), call("get", key=key)]) == {
        "value": exact
    }
    await deployment.refused([call("put", key="long", value={"v": "x" * 25})])
    await deployment.refused([call("put", key="k" * 129, value={})])
    fields = {f"f{index}": None for index in range(16)}
    assert await deployment.output([call("search", filter=fields, limit=3)]) == {"items": []}
    await deployment.refused([call("search", filter={**fields, "f16": None})])
    await deployment.refused([call("search", limit=4)])
    assert await deployment.output([call("get", key="long")]) == {"value": None}


@pytest.mark.asyncio
async def test_one_invocation_makes_at_most_64_writes(deployment):
    await deployment.start()
    error = await deployment.refused(
        [
            {
                "for": {"each": "item", "in": "${ [range(65)] }"},
                "do": [
                    {
                        "step": call(
                            "put", key='${ "k" + ($item | tostring) }', value={"v": "${ $item }"}
                        )
                    }
                ],
            }
        ]
    )
    assert error["details"]["reason"] == "mutation_limit"
    assert await deployment.output([call("get", key="k63")]) == {"value": {"v": 63}}
    assert await deployment.output([call("get", key="k64")]) == {"value": None}


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["put", "delete", "sweep"])
async def test_an_exit_after_the_native_commit_is_recovered_by_a_new_runtime(
    deployment, operation, tmp_path
):
    deployment.bind(retention_seconds=3600)
    await deployment.start()
    await deployment.output([call("put", key="record", value={"v": 1})])
    arguments = {
        "put": {"key": "record", "value": {"v": 2}},
        "delete": {"key": "record"},
        "sweep": {},
    }[operation]
    provider = deployment.engine.native_memory.providers["notes"]
    if operation == "sweep":
        await expire(provider, deployment.config.memory.native[0].collection)
    tasks = [call(operation, **arguments), call("get", key="record")]
    plan, handle = deployment.prepare(tasks, "alice", None)
    await deployment.stop()
    deployment.crash_after_first_write(tasks, handle, tmp_path)

    await deployment.start()
    services = deployment.services
    handle = services.invocations.get(handle.invocation_id)
    assert [item[1] for item in services.memory_writes.requests(handle)] == ["dispatched"]
    # Another invocation writes before the interrupted one continues.
    await deployment.output([call("put", key="record", value={"v": 3})])
    handle = deployment.take_over(handle.invocation_id)
    provider = deployment.engine.native_memory.providers["notes"]
    backend = services.memory_writes._backends[provider.binding]

    async def repeated(_request, _handle):
        raise AssertionError("recovery repeated a committed native write")

    services.memory_writes.register(replace(backend, apply=repeated))
    with authority_scope(authority(services, "alice")):
        result = await deployment.engine.resume(handle, None, plan)
    assert result.status == "completed", result.error
    assert result.output == {"value": {"v": 3}}
    assert [item[1] for item in services.memory_writes.requests(handle)] == ["completed"]


@pytest.mark.asyncio
async def test_revoked_access_stops_an_interrupted_workflow_before_its_next_write(
    deployment, tmp_path
):
    await deployment.start()
    tasks = [
        call("put", key="record", value={"v": 1}),
        call("put", key="after", value={"v": 2}),
    ]
    plan, handle = deployment.prepare(tasks, "alice", None)
    await deployment.stop()
    deployment.crash_after_first_write(tasks, handle, tmp_path)

    allowed = deployment.config.model_copy(deep=True)
    deployment.config.execution_authorization.policy.rules[0].actions.remove("memory.add")
    deployment.config.execution_authorization.version = "2"
    await deployment.start()
    handle = deployment.take_over(handle.invocation_id)
    with authority_scope(authority(deployment.services, "alice")):
        with pytest.raises(OwaError) as denied:
            await deployment.engine.resume(handle, None, plan)
    assert denied.value.details["reason"] == "execution_policy_changed"

    await deployment.stop()
    deployment.config = allowed
    await deployment.start()
    # The committed write stays, and nothing after it ran.
    assert await deployment.output([call("search")]) == {
        "items": [{"key": "record", "value": {"v": 1}}]
    }
