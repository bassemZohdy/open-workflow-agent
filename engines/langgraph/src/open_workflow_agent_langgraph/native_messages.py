"""Report common model text through the pinned SDK's native messages stream."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from langchain_core.messages import AIMessageChunk
from langchain_core.outputs import ChatGenerationChunk, LLMResult
from langchain_core.runnables.config import get_async_callback_manager_for_config
from open_workflow_agent.native_streams import NativeStreamLog

_INDEX = "owa_index"


class NativeMessageObserver:
    """Drive one node's SDK callbacks from already projected text fragments.

    No prompt, model option, tool request or exception enters a callback. The
    SDK handler attributes each fragment to the node whose config is captured.
    """

    def __init__(self, log: NativeStreamLog, config: Mapping[str, Any]) -> None:
        self._log = log
        self._config = dict(config)
        self._runs: dict[str, Any] = {}

    @property
    def available(self) -> bool:
        return self._log.available

    async def start(self, message: str) -> None:
        manager = get_async_callback_manager_for_config(self._config)  # type: ignore[arg-type]
        [run] = await manager.on_chat_model_start({}, [[]], run_id=UUID(message))
        self._runs[message] = run

    async def text(self, message: str, index: int, text: str) -> None:
        chunk = AIMessageChunk(content=text, id=message, additional_kwargs={_INDEX: index})
        await self._runs[message].on_llm_new_token(text, chunk=ChatGenerationChunk(message=chunk))

    async def end(self, message: str, *, completed: bool) -> None:
        run = self._runs.pop(message, None)
        if run is None:
            return
        if completed:
            # An empty result adds no second copy of the message to the stream.
            await run.on_llm_end(LLMResult(generations=[]))
        else:
            await run.on_llm_error(RuntimeError("model message did not complete"))

    def fail(self) -> None:
        self._log.fail("projection_failure")


def project_message(payload: Any) -> tuple[str, dict[str, Any]]:
    """Return the private node name and public data of one native message event."""
    if not isinstance(payload, tuple) or len(payload) != 2:
        raise ValueError("unsupported native message projection")
    chunk, metadata = payload
    if (
        not isinstance(chunk, AIMessageChunk)
        or not isinstance(metadata, dict)
        or not isinstance(metadata.get("langgraph_node"), str)
        or set(chunk.additional_kwargs) != {_INDEX}
    ):
        raise ValueError("unsupported native message projection")
    return metadata["langgraph_node"], {
        "message": chunk.id,
        "index": chunk.additional_kwargs[_INDEX],
        "text": chunk.content,
    }
