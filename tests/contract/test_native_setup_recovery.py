"""A process can stop while an engine creates the tables of its native storage.

Nothing is stored then, so the next process creates the missing tables and runs workflows. If a
table is missing but another one holds rows, the storage is damaged and stays refused.
"""

import os
import sqlite3
from contextlib import closing
from uuid import uuid4

import pytest
from engine_cases import engine_cases
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import InvocationStateError
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

PLAN = compile_workflow(
    {
        "document": {"dsl": "1.0.3", "namespace": "tests", "name": "setup", "version": "1.0.0"},
        "do": [{"a": {"set": {"n": 1}}}, {"b": {"set": {"n": "${ .n + 1 }"}}}],
    }
)
# In the order in which the SDK creates them.
TABLES = {
    ("adk", "sqlite"): ["app_states", "user_states", "sessions", "events"],
    ("adk", "postgresql"): ["app_states", "user_states", "sessions", "events"],
    ("langgraph", "sqlite"): ["checkpoints", "writes"],
    ("langgraph", "postgresql"): ["checkpoints", "checkpoint_blobs", "checkpoint_writes"],
}


@pytest.fixture(params=["sqlite", "postgresql"])
def storage(request, tmp_path):
    """The name of the backend, the services on it, and a way to change the native tables."""
    if request.param == "sqlite":

        def change(name, statements):
            files = {"adk": "adk-sessions.sqlite3", "langgraph": "langgraph-checkpoints.sqlite3"}
            with closing(sqlite3.connect(tmp_path / files[name])) as connection:
                for statement in statements:
                    connection.execute(statement)
                connection.commit()

        yield (
            request.param,
            lambda: RuntimeServices(RuntimeConfig(), model=FakeModel(), database_root=tmp_path),
            change,
        )
        return
    datasource = os.getenv("OWA_TEST_POSTGRES_URL")
    if not datasource:
        pytest.skip("OWA_TEST_POSTGRES_URL is not configured")
    import psycopg
    from psycopg import conninfo

    # The native tables have a fixed schema, which other tests use too.
    database = "native_setup_" + uuid4().hex
    with psycopg.connect(datasource, autocommit=True) as connection:
        connection.execute(f"CREATE DATABASE {database}")
    parts = conninfo.conninfo_to_dict(datasource)
    own = "postgresql://{user}:{password}@{host}:{port}/{database}".format(
        **{"port": 5432, "password": "", **parts}, database=database
    )
    config = RuntimeConfig.model_validate({"persistence": {"datasource": own}})

    def change(name, statements):
        with psycopg.connect(own, autocommit=True) as connection:
            connection.execute(f"SET search_path TO owa_{name}")
            for statement in statements:
                connection.execute(statement)

    try:
        yield request.param, lambda: RuntimeServices(config, model=FakeModel()), change
    finally:
        with psycopg.connect(datasource, autocommit=True) as connection:
            connection.execute(f"DROP DATABASE {database} WITH (FORCE)")


async def run(name, engine_type, create):
    """Runs the workflow in a new engine. First it asks whether the run has begun before."""
    services = create()
    engine = engine_type()
    await engine.initialize(services)
    try:
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=PLAN.name,
            workflow_version=PLAN.version,
            workflow_fingerprint=PLAN.fingerprint,
        )
        services.invocations.bind_input(handle, {})
        begun = await engine._scheduled_native_state_exists(handle, PLAN)
        result = await engine.invoke(PLAN, handle, {})
        return begun, result.status, result.output
    finally:
        await engine.shutdown()
        services.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("name,engine_type", engine_cases())
async def test_interrupted_native_setup_is_completed(storage, name, engine_type):
    backend, create, change = storage
    native = engine_type().native
    if name not in ("adk", "langgraph"):
        pytest.skip("this engine has no native storage of its own")
    if not (native.available if name == "adk" else native.task_nodes_available):
        assert os.getenv("OWA_TEST_REQUIRED_ENGINE") != name
        pytest.skip("only the engine's own SDK has native storage")
    tables = TABLES[name, backend]
    done = (False, "completed", {"n": 2})
    assert await run(name, engine_type, create) == done

    for kept in range(len(tables)):
        emptied = [f"DELETE FROM {table}" for table in reversed(tables)]
        if (name, backend) == ("langgraph", "postgresql"):
            emptied.append(f"DELETE FROM checkpoint_migrations WHERE v > {kept}")
        change(name, emptied + [f"DROP TABLE {table}" for table in reversed(tables[kept:])])
        assert await run(name, engine_type, create) == done

    change(name, [f"DROP TABLE {tables[-1]}"])
    with pytest.raises(InvocationStateError, match="schema is incomplete"):
        await run(name, engine_type, create)
