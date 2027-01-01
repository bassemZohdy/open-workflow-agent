"""Engine-neutral observation of the tool calls which an agent makes.

An engine may install one observer around a task it executes. The common tool
boundary then reports when an authorized, deployment-bound tool starts and how
it ends. Observation never dispatches a tool, sees its arguments or result,
records a receipt or faults the workflow: a failed observer is disabled and the
tool continues.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from typing import Literal, Protocol
from uuid import uuid4

ToolCallOutcome = Literal["completed", "faulted", "interrupted"]


class ToolCallObserver(Protocol):
    """Receives the start and one outcome of each observed tool call.

    ``call`` is a fresh opaque identifier, never a provider or SDK identity.
    ``interrupted`` means that the call was cancelled or suspended, not failed.
    """

    @property
    def available(self) -> bool: ...

    async def start(self, call: str, tool: str) -> None: ...

    async def end(self, call: str, outcome: ToolCallOutcome) -> None: ...

    def fail(self) -> None: ...


_OBSERVER: ContextVar[ToolCallObserver | None] = ContextVar("owa_tool_calls", default=None)


@contextmanager
def tool_call_observer(observer: ToolCallObserver | None) -> Iterator[None]:
    """Select the observer for this task only; ``None`` hides an enclosing one."""
    token = _OBSERVER.set(observer)
    try:
        yield
    finally:
        _OBSERVER.reset(token)


def _fail(observer: ToolCallObserver) -> None:
    try:
        observer.fail()
    except Exception:
        pass  # Observation cleanup never controls the tool.


@asynccontextmanager
async def observe_tool_call(tool: str) -> AsyncIterator[None]:
    """Report the enclosed call, if its task selected an observer."""
    observer = _OBSERVER.get()
    if observer is None or not observer.available:
        yield
        return
    call = uuid4().hex
    started = True
    try:
        await observer.start(call, tool)
    except Exception:
        started = False
        _fail(observer)
    outcome: ToolCallOutcome = "interrupted"
    try:
        yield
        outcome = "completed"
    except Exception:
        outcome = "faulted"
        raise
    finally:
        # Always end a started call, so that the adapter can release its state.
        if started:
            try:
                await observer.end(call, outcome)
            except Exception:
                _fail(observer)
