"""Provider text observation keeps the common completion contract unchanged."""

from __future__ import annotations

import asyncio
import sys
from types import SimpleNamespace

import pytest
from open_workflow_agent.catalog import BoundedModel, FakeModel, LiteLLMModel
from open_workflow_agent.config import ProviderBoundsConfig
from open_workflow_agent.credential_guard import capture_credentials
from open_workflow_agent.errors import ModelError, _ModelOutcomeUncertain
from open_workflow_agent.model_text import model_text_observer
from open_workflow_agent.security import SecretReference


class Observer:
    def __init__(self, *, fail_on=None):
        self.available = True
        self.fail_on = fail_on
        self.messages = {}
        self.ended = {}
        self.failed = 0

    async def start(self, message):
        if self.fail_on == "start":
            raise RuntimeError("controlled")
        self.messages[message] = []

    async def text(self, message, index, text):
        if self.fail_on == "text":
            raise RuntimeError("controlled")
        assert index == len(self.messages[message])
        self.messages[message].append(text)

    async def end(self, message, *, completed):
        if self.fail_on == "end":
            raise RuntimeError("controlled")
        self.ended[message] = completed

    def fail(self):
        self.failed += 1
        self.available = False

    @property
    def fragments(self):
        assert len(self.messages) == 1
        return next(iter(self.messages.values()))


def chunk(content=None, *, finish=None, **delta):
    return {
        "choices": [
            {"index": 0, "delta": {"content": content, **delta}, "finish_reason": finish},
        ]
    }


class Stream:
    def __init__(self, items, *, error=None, hang=False):
        self.items = list(items)
        self.error = error
        self.hang = hang
        self.closed = 0

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self.items:
            return self.items.pop(0)
        if self.hang:
            await asyncio.sleep(60)
        if self.error is not None:
            raise self.error
        raise StopAsyncIteration

    async def aclose(self):
        self.closed += 1


@pytest.fixture
def provider(monkeypatch):
    state = SimpleNamespace(response=None, calls=[])

    async def completion(**kwargs):
        state.calls.append(kwargs)
        return state.response

    monkeypatch.setitem(sys.modules, "litellm", SimpleNamespace(acompletion=completion))
    return state


def tool(index, arguments=None, *, name=None, identifier=None):
    return {
        "index": index,
        "id": identifier,
        "type": "function" if name else None,
        "function": {"name": name, "arguments": arguments},
    }


@pytest.mark.asyncio
async def test_streaming_is_requested_only_for_a_selected_observer(provider):
    provider.response = {"choices": [{"message": {"content": "whole"}}]}
    assert await LiteLLMModel("provider/unit").complete("q") == "whole"
    assert "stream" not in provider.calls[0]

    observer = Observer()
    provider.response = stream = Stream([chunk("he"), chunk("llo"), chunk(finish="stop")])
    with model_text_observer(observer):
        assert await LiteLLMModel("provider/unit").complete("q") == "hello"
        # A nested None hides the enclosing observer, as for a child invocation.
        with model_text_observer(None):
            provider.response = {"choices": [{"message": {"content": "child"}}]}
            assert await LiteLLMModel("provider/unit").complete("q") == "child"
    assert [call.get("stream") for call in provider.calls] == [None, True, None]
    assert observer.fragments == ["he", "llo"] and stream.closed == 1
    assert list(observer.ended.values()) == [True] and not observer.failed


@pytest.mark.asyncio
async def test_unavailable_observer_does_not_change_the_provider_request(provider):
    observer = Observer()
    observer.available = False
    provider.response = {"choices": [{"message": {"content": "whole"}}]}
    with model_text_observer(observer):
        assert await LiteLLMModel("provider/unit").complete("q") == "whole"
    assert "stream" not in provider.calls[0] and observer.messages == {}


@pytest.mark.asyncio
async def test_provider_that_returns_a_whole_message_publishes_it_once(provider):
    observer = Observer()
    provider.response = {"choices": [{"message": {"content": "whole"}}]}
    with model_text_observer(observer):
        assert await LiteLLMModel("provider/unit").complete("q") == "whole"
    assert observer.fragments == ["whole"]


@pytest.mark.asyncio
async def test_tool_requests_are_assembled_and_never_published(provider):
    observer = Observer()
    provider.response = Stream(
        [
            chunk("looking"),
            chunk("", tool_calls=[tool(0, "", name="find", identifier="a")]),
            chunk(tool_calls=[tool(0, '{"q":')]),
            chunk(tool_calls=[tool(1, '{"n":1}', name="count", identifier="b"), tool(0, '"x"}')]),
            chunk(finish="tool_calls"),
            {"choices": []},
        ]
    )
    with model_text_observer(observer):
        result = await LiteLLMModel("provider/unit").complete("q")
    assert result == {
        "content": "looking",
        "tool_calls": [
            {"name": "find", "arguments": {"q": "x"}},
            {"name": "count", "arguments": {"n": 1}},
        ],
    }
    assert observer.fragments == ["looking"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "items,expected",
    [
        ([chunk(function_call={"name": "f", "arguments": "{}"}), chunk(finish="stop")], None),
        ([chunk("", tool_calls=[tool(0, "{}", name="f")]), chunk(finish="stop")], None),
    ],
)
async def test_tool_only_results_match_the_nonstreaming_shape(provider, items, expected):
    provider.response = Stream(items)
    with model_text_observer(Observer()):
        result = await LiteLLMModel("provider/unit").complete("q")
    assert result == {"content": expected, "tool_calls": [{"name": "f", "arguments": {}}]}


@pytest.mark.asyncio
@pytest.mark.parametrize("content,expected", [("", ""), (None, None)])
async def test_empty_answers_match_the_nonstreaming_shape(provider, content, expected):
    provider.response = Stream([chunk(content, finish="stop")])
    observer = Observer()
    with model_text_observer(observer):
        assert await LiteLLMModel("provider/unit").complete("q") == expected
    assert observer.fragments == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "items,bounds",
    [
        ([{"choices": None}], {}),
        ([{"choices": [chunk()["choices"][0]] * 2}], {}),
        ([{"choices": [{"index": 1, "delta": {}}]}], {}),
        ([chunk(role="tool")], {}),
        ([chunk(["part"])], {}),
        ([chunk(refusal="no")], {}),
        ([chunk("\ud800")], {}),
        ([chunk("a", finish="stop"), chunk("b")], {}),
        ([chunk("abc"), chunk("def")], {"max_output_bytes": 5}),
        ([chunk(tool_calls="x")], {}),
        ([chunk(tool_calls=[tool(1, "{}", name="f")])], {}),
        ([chunk(tool_calls=[tool(True, "{}", name="f")])], {}),
        ([chunk(tool_calls=[tool(0, "{}", name="f")])], {"max_tool_calls": 0}),
        ([chunk(tool_calls=[tool(0, "{}", name="f"), tool(0, "", name="g")])], {}),
        ([chunk(tool_calls=[tool(0, 5, name="f")])], {}),
        ([chunk(tool_calls=[tool(0, "{", name="f"), tool(0, "}")])], {"max_argument_bytes": 1}),
        ([chunk(tool_calls=[tool(0, "{", name="f")]), chunk(finish="stop")], {}),
        ([chunk(tool_calls=[tool(0, "{}")]), chunk(finish="stop")], {}),
    ],
)
async def test_malformed_streams_leave_an_uncertain_outcome(provider, items, bounds):
    provider.response = stream = Stream(items)
    observer = Observer()
    model = LiteLLMModel("provider/unit", bounds=ProviderBoundsConfig(**bounds))
    with model_text_observer(observer), pytest.raises(_ModelOutcomeUncertain) as caught:
        await model.complete("q")
    assert caught.value.details == {"reason": "invalid_response"}
    assert stream.closed == 1 and list(observer.ended.values()) == [False]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stream,timeout,reason",
    [
        (Stream([chunk("part")]), 30, "incomplete_stream"),
        (Stream([chunk("part")], error=OSError("secret host")), 30, "transport_failure"),
        (Stream([chunk("part")], hang=True), 0.05, "timeout"),
    ],
)
async def test_interrupted_streams_are_uncertain_and_not_a_partial_answer(
    provider, stream, timeout, reason
):
    provider.response = stream
    observer = Observer()
    model = LiteLLMModel("provider/unit", bounds=ProviderBoundsConfig(timeout_seconds=timeout))
    with model_text_observer(observer), pytest.raises(_ModelOutcomeUncertain) as caught:
        await model.complete("q")
    assert caught.value.details == {"reason": reason} and "secret" not in str(caught.value)
    assert observer.fragments == ["part"] and list(observer.ended.values()) == [False]
    assert stream.closed == 1 and len(provider.calls) == 1


@pytest.mark.asyncio
async def test_cancellation_closes_the_stream_and_propagates(provider):
    provider.response = stream = Stream([chunk("part")], hang=True)
    observer = Observer()

    async def run():
        with model_text_observer(observer):
            await LiteLLMModel("provider/unit").complete("q")

    task = asyncio.create_task(run())
    while not observer.messages or not observer.fragments:
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert stream.closed == 1 and list(observer.ended.values()) == [False]


@pytest.mark.asyncio
async def test_credentials_split_across_fragments_are_withheld(provider, monkeypatch):
    monkeypatch.setenv("OWA_TEST_STREAM_KEY", "sk-private")
    provider.response = Stream(
        [chunk("key sk-p"), chunk("riv"), chunk("ate end sk-"), chunk(finish="stop")]
    )
    observer = Observer()
    model = LiteLLMModel(
        "provider/unit", credentials={"api_key": SecretReference(from_env="OWA_TEST_STREAM_KEY")}
    )
    with model_text_observer(observer):
        result = await model.complete("q")
    assert "".join(observer.fragments) == result == "key [REDACTED] end sk-"
    assert not any("sk-p" in item or "riv" in item for item in observer.fragments)


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["start", "text", "end"])
async def test_observer_failure_never_changes_the_completion(provider, stage):
    provider.response = Stream([chunk("he"), chunk("llo"), chunk(finish="stop")])
    observer = Observer(fail_on=stage)
    with model_text_observer(observer):
        assert await LiteLLMModel("provider/unit").complete("q") == "hello"
    assert observer.failed == 1 and len(provider.calls) == 1


@pytest.mark.asyncio
async def test_changed_credential_binding_ends_observation_only():
    class Capturing(Observer):
        async def text(self, message, index, text):
            await super().text(message, index, text)
            capture_credentials("late-secret")

    observer = Capturing()
    with model_text_observer(observer):
        assert await FakeModel("a" * 5000).complete("q") == "a" * 5000
    assert observer.failed == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response,expected",
    [
        ("text", ["text"]),
        ({"content": "text", "score": 1}, ["text"]),
        ("x" * 5000, ["x" * 4096, "x" * 904]),
        ({"answer": 42}, None),
        ("", None),
    ],
)
async def test_whole_deterministic_answers_publish_only_their_text(response, expected):
    observer = Observer()
    with model_text_observer(observer):
        assert await BoundedModel(FakeModel(response), ProviderBoundsConfig()).complete("q") == (
            response
        )
    assert observer.messages == {} if expected is None else observer.fragments == expected


@pytest.mark.asyncio
async def test_default_deterministic_echo_and_failures():
    observer = Observer()
    with model_text_observer(observer):
        assert await FakeModel().complete({"input": "hi"}) == {"response": "hi"}
        with pytest.raises(ModelError):
            await FakeModel(failures=1).complete("q")
    assert observer.fragments == ["hi"]


@pytest.mark.asyncio
async def test_actual_litellm_stream_matches_its_nonstreaming_result():
    pytest.importorskip("litellm")
    answer = "The quick brown fox jumps over the lazy dog."
    model = LiteLLMModel("openai/gpt-4o-mini", options={"mock_response": answer})
    observer = Observer()
    assert await model.complete("q") == answer
    with model_text_observer(observer):
        assert await model.complete("q") == answer
    assert len(observer.fragments) > 1 and "".join(observer.fragments) == answer
