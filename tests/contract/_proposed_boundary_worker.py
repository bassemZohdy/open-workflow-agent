"""Runs one case of ``test_proposed_boundary_tests.py`` once for each write of its first process.

Every run has processes of its own. They are forked, so that the engine is imported only once.
"""

import asyncio
import importlib
import json
import os
import signal
import sqlite3
import sys
import time
import traceback
from pathlib import Path

from _proposed_restart_worker import ENDS, ENGINES, write
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import InvocationStateConflict, InvocationStateError
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

AT_ONCE = 4


class Writes:
    """Counts the commits of all SQLite connections and acts just before the chosen one."""

    def __init__(self):
        self.count = 0
        self.chosen = 0
        self.act = lambda: None
        connect = sqlite3.connect

        def traced(*arguments, **options):
            connection = connect(*arguments, **options)
            connection.set_trace_callback(self.statement)
            return connection

        sqlite3.connect = sqlite3.dbapi2.connect = traced

    def statement(self, sql):
        if self.chosen and sql.strip().upper().startswith("COMMIT"):
            self.count += 1
            if self.count == self.chosen:
                self.act()


async def process(case, name, directory, mode, chosen):
    writes = Writes()
    services = RuntimeServices(RuntimeConfig(), model=FakeModel(), database_root=directory)
    module, engine_type = ENGINES[name]
    engine = getattr(importlib.import_module(module), engine_type)()
    await engine.initialize(services)
    if mode == "start":
        engine._execution_ownership_seconds = 3  # How long a killed process keeps the workflow.
    document = {"dsl": "1.0.3", "namespace": "tests", "name": case["id"], "version": "1.0.0"}
    plan = compile_workflow({"document": document, **case["workflow"]})
    first, second = case["events"]
    running = []

    async def deliver(event):
        await services.event_bus.publish(event, default_source="urn:tests")

    def begin():
        handle = services.invocations.create(
            engine=name,
            session_id=None,
            user_id=None,
            workflow_name=plan.name,
            workflow_version=plan.version,
            workflow_fingerprint=plan.fingerprint,
        )
        return handle.invocation_id, handle

    async def until(invocation, *states):
        while (handle := services.invocations.get(invocation)).status not in (*states, *ENDS):
            await asyncio.sleep(0.02)
        return handle

    never_started = False
    if mode == "start":
        invocation, handle = begin()
        write(directory / "ready.json", invocation)
        loop = asyncio.get_running_loop()
        if case["scenario"] == "arrive":
            writes.act = lambda: loop.call_soon_threadsafe(
                lambda: running.append(loop.create_task(deliver(second)))
            )
        else:
            writes.act = lambda: os.kill(os.getpid(), signal.SIGKILL)
        writes.chosen = chosen
        await deliver(first)
        running.append(asyncio.create_task(engine.invoke(plan, handle, case["input"])))
        if case["scenario"] != "arrive":
            handle = await until(invocation, "waiting")
            if case["scenario"] == "cancel":
                await engine.cancel(handle)
            await deliver(second)
            await deliver(first)
        elif chosen > 1:  # It may listen for the event only after its last write before that.
            await until(invocation, "waiting")
            while services.invocations.get(invocation).status == "waiting":
                await asyncio.sleep(0.02)
                if writes.count < chosen:
                    await deliver(second)
        await until(invocation)
    else:
        invocation = json.loads((directory / "ready.json").read_text(encoding="utf-8"))
        # Whoever sent the events got no answer and sends them again.
        await deliver(first)
        await deliver(second)
        while (handle := services.invocations.get(invocation)).status not in ENDS:
            try:
                await engine.resume(handle, None, plan)
            except InvocationStateConflict:
                await asyncio.sleep(0.1)  # The killed process still has it.
            except InvocationStateError:
                assert not never_started
                never_started = True
                invocation, handle = begin()
                running.append(asyncio.create_task(engine.invoke(plan, handle, case["input"])))
                await until(invocation)
    await asyncio.sleep(0.1)  # Whatever would run once more has started by now.
    handle = services.invocations.get(invocation)
    write(
        directory / f"{mode}.json",
        {
            "never_started": never_started,
            "writes": writes.count,
            "status": handle.status,
            "output": handle.output,
            "error": handle.error,
        },
    )


def fork(case, name, directory, mode, chosen):
    child = os.fork()
    if child:
        return child
    try:
        log = os.open(directory / f"{mode}.log", os.O_CREAT | os.O_WRONLY)
        os.dup2(log, 1)
        os.dup2(log, 2)
        signal.alarm(60)
        asyncio.run(process(case, name, directory, mode, chosen))
    except BaseException:
        traceback.print_exc()
        sys.stderr.flush()
        os._exit(1)
    os._exit(0)


def main(root, name):
    case = json.loads((root / "case.json").read_text(encoding="utf-8"))
    importlib.import_module(ENGINES[name][0])
    results = {}
    active = {}
    chosen, finished = 0, False
    deadline = time.monotonic() + 540
    while active or not finished:
        assert time.monotonic() < deadline
        while len(active) < AT_ONCE and not finished:
            chosen += 1
            directory = root / str(chosen)
            directory.mkdir()
            active[fork(case, name, directory, "start", chosen)] = (chosen, "start")
        child, code = os.wait()
        number, mode = active.pop(child)
        directory = root / str(number)
        if mode == "start" and code == signal.SIGKILL:
            active[fork(case, name, directory, "again", 0)] = (number, "again")
            continue
        assert code == 0, (number, mode, (directory / f"{mode}.log").read_text()[-4000:])
        result = json.loads((directory / f"{mode}.json").read_text(encoding="utf-8"))
        results[number] = {**result, "stopped": mode == "again"}
        # The run has fewer writes than this one was to act on.
        finished = finished or (mode == "start" and result["writes"] < number)
    write(root / "results.json", [results[number] for number in sorted(results)])


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2])
