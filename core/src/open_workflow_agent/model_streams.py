"""Assemble a provider's streamed completion into the common nonstreaming shape.

The assembled message passes through the same finite response validation as a
nonstreaming completion. Fragments of tool requests, refusals and provider
metadata are never published as text.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from .errors import _ModelOutcomeUncertain
from .model_responses import _field, _invalid, _utf8_length

_MAX_CHUNKS = 65_536


def _uncertain(reason: str) -> _ModelOutcomeUncertain:
    return _ModelOutcomeUncertain(
        "model provider outcome remains unresolved", details={"reason": reason}
    )


class _Function:
    __slots__ = ("identifier", "kind", "name", "arguments", "size")

    def __init__(self) -> None:
        self.identifier: str | None = None
        self.kind: str | None = None
        self.name: str | None = None
        self.arguments: list[str] = []
        self.size = 0

    def _once(self, field: str, value: Any) -> None:
        if value is None or value == "":
            return
        current = getattr(self, field)
        if type(value) is not str or (current is not None and current != value):
            raise _invalid("inconsistent_tool_fragment")
        setattr(self, field, value)

    def add(self, function: Any, *, limit: int) -> None:
        self._once("name", _field(function, "name"))
        arguments = _field(function, "arguments")
        if arguments is None:
            return
        if type(arguments) is not str:
            raise _invalid("argument_limit")
        self.size += _utf8_length(arguments, "argument_limit")
        if self.size > limit:
            raise _invalid("argument_limit")
        self.arguments.append(arguments)

    def value(self) -> dict[str, Any]:
        return {"name": self.name, "arguments": "".join(self.arguments)}


async def _close(stream: Any) -> None:
    close = getattr(stream, "aclose", None)
    if not callable(close):
        return
    try:
        async with asyncio.timeout(1):
            await close()
    except Exception:
        pass  # The original outcome is already decided; closing is best effort.


async def assemble_completion(
    stream: Any,
    publish: Callable[[str], Awaitable[None]],
    *,
    max_output_bytes: int,
    max_tool_calls: int,
    max_argument_bytes: int,
) -> Any:
    """Consume one choice to its finish marker, or report an uncertain outcome."""
    parts: list[str] = []
    size = chunks = 0
    saw_content = finished = False
    tools: dict[int, _Function] = {}
    legacy: _Function | None = None
    try:
        iterator = aiter(stream)
        while True:
            try:
                chunk = await anext(iterator)
            except StopAsyncIteration:
                break
            except TimeoutError:
                raise
            except Exception:
                raise _uncertain("transport_failure") from None
            chunks += 1
            if chunks > _MAX_CHUNKS:
                raise _invalid("data_limit")
            choices = _field(chunk, "choices")
            if type(choices) is not list or len(choices) > 1:
                raise _invalid("invalid_choices")
            if not choices:
                continue  # Usage-only chunk.
            choice = choices[0]
            if _field(choice, "index", 0) not in (0, None):
                raise _invalid("invalid_choices")
            delta = _field(choice, "delta")
            content = _field(delta, "content")
            calls = _field(delta, "tool_calls")
            function = _field(delta, "function_call")
            if _field(delta, "role") not in (None, "", "assistant"):
                raise _invalid("invalid_message")
            if _field(delta, "refusal"):
                raise _invalid("unsupported_refusal")
            if finished and (content or calls or function is not None):
                raise _invalid("content_after_finish")
            if content is not None:
                if type(content) is not str:
                    raise _invalid("unsupported_content")
                saw_content = True
                size += _utf8_length(content, "invalid_data")
                if size > max_output_bytes:
                    raise _invalid("data_limit")
                if content:
                    parts.append(content)
                    await publish(content)
            if calls:
                if type(calls) is not list:
                    raise _invalid("tool_count_limit")
                for call in calls:
                    index = _field(call, "index")
                    # A new request may only follow the ones already started.
                    if type(index) is not int or not 0 <= index <= len(tools):
                        raise _invalid("inconsistent_tool_fragment")
                    if index >= max_tool_calls:
                        raise _invalid("tool_count_limit")
                    tool = tools.setdefault(index, _Function())
                    tool._once("identifier", _field(call, "id"))
                    tool._once("kind", _field(call, "type"))
                    tool.add(_field(call, "function"), limit=max_argument_bytes)
            if function is not None:
                legacy = legacy or _Function()
                legacy.add(function, limit=max_argument_bytes)
            if _field(choice, "finish_reason") is not None:
                finished = True
    finally:
        await _close(stream)
    if not finished:
        # A truncated body cannot be distinguished from a complete answer.
        raise _uncertain("incomplete_stream")
    requested = bool(tools) or legacy is not None
    message: dict[str, Any] = {
        "role": "assistant",
        "content": "".join(parts) if parts or (saw_content and not requested) else None,
    }
    if tools:
        message["tool_calls"] = [
            {
                "id": tool.identifier,
                "type": tool.kind or "function",
                "function": tool.value(),
            }
            for _, tool in sorted(tools.items())
        ]
    if legacy is not None:
        message["function_call"] = legacy.value()
    return {"choices": [{"message": message}]}
