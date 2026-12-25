"""A deterministic model that does what its prompt says, for branches that run at the same time."""

import asyncio

from open_workflow_agent.credential_guard import credential_scope
from open_workflow_agent.errors import ModelError
from open_workflow_agent.model_text import publish_model_text


class ActingModel:
    """Follows the prompt's ``act``. A held call or tool ends only when it is cancelled.

    An answer or failure comes once ``after`` calls or tools are held.
    """

    def __init__(self):
        self.calls = []
        self.tool_calls = 0
        self.held = 0
        self.cancelled = 0

    async def hold(self):
        self.held += 1
        try:
            await asyncio.Event().wait()
        finally:
            self.cancelled += 1

    async def complete(self, prompt, *, options=None):
        act = prompt["act"]
        self.calls.append(act)
        if act in {"answer", "fail"}:
            while self.held < prompt.get("after", 0):
                await asyncio.sleep(0.001)
        if act == "fail":
            raise ModelError("controlled failure")
        if act == "hold" or (act == "ask-then-hold" and "tool_results" in prompt):
            await self.hold()
        request = {"name": "act", "arguments": {"held": act == "ask-held-tool"}}
        answer = "answered" if act == "answer" else {"content": "asking", "tool_call": request}
        with credential_scope():
            await publish_model_text(answer)
        return answer

    async def invoke_tool(self, name, arguments):
        self.tool_calls += 1
        if arguments["held"]:
            await self.hold()
        return None
