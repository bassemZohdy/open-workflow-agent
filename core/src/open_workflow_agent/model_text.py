"""Engine-neutral observation of model text while a completion is in progress.

An engine may install one observer around a task it executes. Model adapters
then publish credential-projected text fragments to it. Observation never
dispatches a completion, changes its result, records a receipt or faults the
workflow: a failed observer is disabled and the completion continues.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from typing import Any, Protocol
from uuid import uuid4

from .credential_streams import CredentialTextStream

_MAX_FEED = 16_384
_MAX_FRAGMENT = 4096


class ModelTextObserver(Protocol):
    """Receives one ordered fragment sequence per model completion.

    ``message`` is a fresh opaque identifier, never a provider or SDK identity.
    ``end`` reports whether the provider message was assembled completely.
    """

    @property
    def available(self) -> bool: ...

    async def start(self, message: str) -> None: ...

    async def text(self, message: str, index: int, text: str) -> None: ...

    async def end(self, message: str, *, completed: bool) -> None: ...

    def fail(self) -> None: ...


_OBSERVER: ContextVar[ModelTextObserver | None] = ContextVar("owa_model_text", default=None)


@contextmanager
def model_text_observer(observer: ModelTextObserver | None) -> Iterator[None]:
    """Select the observer for this task only; ``None`` hides an enclosing one."""
    token = _OBSERVER.set(observer)
    try:
        yield
    finally:
        _OBSERVER.reset(token)


class ModelText:
    """One completion's private projection and fragment ordering."""

    __slots__ = ("_observer", "_projection", "_message", "_index")

    def __init__(self, observer: ModelTextObserver) -> None:
        self._observer: ModelTextObserver | None = observer
        self._projection: CredentialTextStream | None = None
        self._message = uuid4().hex
        self._index = 0

    @property
    def active(self) -> bool:
        return self._observer is not None and self._observer.available

    def _fail(self) -> None:
        observer, self._observer = self._observer, None
        if self._projection is not None:
            self._projection.close()
        if observer is not None:
            try:
                observer.fail()
            except Exception:
                pass  # Observation cleanup never controls the completion.

    async def _publish(self, text: str) -> None:
        for position in range(0, len(text), _MAX_FRAGMENT):
            if self._observer is None or not self._observer.available:
                return
            fragment = text[position : position + _MAX_FRAGMENT]
            await self._observer.text(self._message, self._index, fragment)
            self._index += 1

    async def _start(self) -> None:
        if self._observer is None:
            return
        try:
            self._projection = CredentialTextStream(
                max_chunk_bytes=_MAX_FEED * 4, max_total_bytes=16_777_216, max_chunks=65_536
            )
            await self._observer.start(self._message)
        except Exception:
            self._fail()

    async def feed(self, text: str) -> None:
        if not self.active or self._projection is None:
            return
        try:
            for position in range(0, len(text), _MAX_FEED):
                await self._publish(self._projection.feed(text[position : position + _MAX_FEED]))
        except Exception:
            self._fail()

    async def finish(self) -> None:
        """Release text withheld as a possible credential prefix."""
        if not self.active or self._projection is None:
            return
        try:
            await self._publish(self._projection.finish())
            if self._observer is not None:
                await self._observer.end(self._message, completed=True)
                self._observer = None
        except Exception:
            self._fail()

    async def _abandon(self) -> None:
        # The withheld tail of an unfinished message is discarded, not flushed.
        if self._projection is not None:
            self._projection.close()
        observer, self._observer = self._observer, None
        if observer is not None:
            try:
                await observer.end(self._message, completed=False)
            except Exception:
                pass


@asynccontextmanager
async def observe_model_text() -> AsyncIterator[ModelText | None]:
    """Open an observation inside the caller's active credential scope, if selected.

    Call only after credentials have been captured: a later capture changes the
    projection binding and ends observation.
    """
    observer = _OBSERVER.get()
    if observer is None or not observer.available:
        yield None
        return
    text = ModelText(observer)
    await text._start()
    try:
        yield text
    finally:
        await text._abandon()


async def publish_model_text(result: Any) -> None:
    """Publish the text of a completion which its adapter returned whole."""
    content = result.get("content") if isinstance(result, dict) else result
    if type(content) is not str or not content:
        return
    async with observe_model_text() as text:
        if text is not None:
            await text.feed(content)
            await text.finish()
