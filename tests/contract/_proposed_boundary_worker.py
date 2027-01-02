"""Runs one case of ``test_proposed_boundary_tests.py`` once for each write of its first process.

Every run has processes of its own. They are forked where that is possible, so that the engine is
imported only once.
"""

import asyncio
import importlib
import json
import multiprocessing.connection
import os
import sqlite3
import sys
import time
from pathlib import Path

from _proposed_restart_worker import ENDS, ENGINES, write
from open_workflow_agent.catalog import FakeModel
from open_workflow_agent.config import RuntimeConfig
from open_workflow_agent.errors import InvocationStateConflict, InvocationStateError
from open_workflow_agent.services import RuntimeServices
from open_workflow_agent.workflow import compile_workflow

AT_ONCE = 4
STOPPED = 86  # The exit code of a process that stopped at its write.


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


async def process(case, name, directory, mode, chosen, after_cancel):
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

    reached = {"cancelled": False}

    def stop():
        # Once the second task has started, there is a checkpoint after the first one.
        events = [event.as_dict()["data"] for event in services.lifecycle_events.snapshot(1000)]
        second_task = any("/do/1/" in (event.get("task_reference") or "") for event in events)
        write(directory / "reached.json", {**reached, "second_task": second_task})
        os._exit(STOPPED)  # Nothing else is written or closed.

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
            writes.act = stop
        writes.chosen = 0 if after_cancel else chosen
        await deliver(first)
        running.append(asyncio.create_task(engine.invoke(plan, handle, case["input"])))
        if case["scenario"] != "arrive":
            handle = await until(invocation, "waiting")
            if case["scenario"] == "cancel":
                reached["cancelled"] = (await engine.cancel(handle)).status == "cancelled"
                if after_cancel:
                    writes.chosen = chosen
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


def enter(case, name, directory, mode, chosen, after_cancel):
    log = os.open(directory / f"{mode}.log", os.O_CREAT | os.O_WRONLY)
    os.dup2(log, 1)
    os.dup2(log, 2)
    asyncio.run(process(case, name, directory, mode, chosen, after_cancel))


def main(root, name):
    case = json.loads((root / "case.json").read_text(encoding="utf-8"))
    importlib.import_module(ENGINES[name][0])
    methods = multiprocessing.get_all_start_methods()
    context = multiprocessing.get_context("fork" if "fork" in methods else "spawn")
    results = {}
    active = []
    number, chosen, finished = 0, 0, False
    # Few writes follow a cancellation, and background writes move them. So a second round counts
    # from the stored cancellation, and stops at each of them on every machine.
    after_cancel = False
    deadline = time.monotonic() + 540

    def launch(number, mode, at, after_cancel):
        directory = root / str(number)
        arguments = (case, name, directory, mode, at, after_cancel)
        child = context.Process(target=enter, args=arguments, daemon=True)
        child.start()
        active.append((child, number, mode, directory, at))

    while active or not finished:
        assert time.monotonic() < deadline, [(number, mode) for _, number, mode, *_ in active]
        while len(active) < AT_ONCE and not finished:
            number, chosen = number + 1, chosen + 1
            (root / str(number)).mkdir()
            launch(number, "start", chosen, after_cancel)
        multiprocessing.connection.wait([child.sentinel for child, *_ in active], timeout=1)
        for entry in [entry for entry in active if not entry[0].is_alive()]:
            active.remove(entry)
            child, ended, mode, directory, at = entry
            if mode == "start" and child.exitcode == STOPPED:
                launch(ended, "again", 0, False)
                continue
            assert child.exitcode == 0, (
                ended,
                mode,
                (directory / f"{mode}.log").read_text(encoding="utf-8")[-4000:],
            )
            result = json.loads((directory / f"{mode}.json").read_text(encoding="utf-8"))
            reached = directory / "reached.json"
            results[ended] = {
                **result,
                "reached": json.loads(reached.read_text(encoding="utf-8"))
                if mode == "again"
                else None,
            }
            # The run has fewer writes than this one was to act on.
            finished = finished or (mode == "start" and result["writes"] < at)
        if finished and not active and case["scenario"] == "cancel" and not after_cancel:
            chosen, finished, after_cancel = 0, False, True
    write(root / "results.json", [results[number] for number in sorted(results)])


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2])
