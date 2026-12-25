# S4-04 proposed tests on ADK, LangGraph Python and JavaScript

Recorded 2026-12-25. This is a local development run, not hosted CI and not a
conformance result.

<a id="proposed-tests-run"></a>

## Run

Commands (Linux, Node 24.24.0), from `engines/adk` (extra `native`), `engines/langgraph`
(extra `sqlite`) and `engines/langgraph-js`:

```
OWA_TEST_REQUIRED_ENGINE=<engine> uv run --locked --extra <extra> --with pytest --with pytest-asyncio --with httpx pytest ../../tests/contract/test_proposed_tests.py
npm test
```

[One shared fixture](../../tests/fixtures/proposed-tests.json) holds 68 cases for 12 of the
443 proposed tests. All 68 pass on ADK, LangGraph Python and Node. Each case states the
expected output or full error, the number of model calls, and the task history: which tasks
start, complete and fault, and in which order. Python reads the history from core's
lifecycle events and also checks that they begin and end with those of the workflow. Node
reads it from its native task events. Inside a `fork` only the order within each branch is
fixed.

Eight deliberate faults in the Node engine, such as linear instead of exponential backoff,
fork results in the wrong order or a skipped task whose input is still transformed, each
make at least one case fail.

## What the cases show

| Test | Cases | Shown |
| --- | ---: | --- |
| T01 | 1 | `set`, a function call and `set` count to 3, one after the other. |
| T02 | 4 | The first matching case wins, for -1, 0 and 1, and without a match or default the next task runs. |
| T03 | 2 | A skipped task passes its raw input on. Its failing `input.from` does not run and the model is not called. |
| T04 | 4 | `exit` and `end` in a nested scope give different histories. Jumps into or out of a scope are refused before the run. |
| T05 | 5 | Named and default loop variables, `while` stopping at index 2, an empty list, object and scalar results. |
| T06 | 1 | The outputs are in declaration order although the second branch ends first. The next task starts after both. |
| T12 | 6 | The order input schema, `input.from`, task, `output.as`, output schema, `export.as`, export schema. The new context replaces the old one. |
| T14 | 1 | Two branches export the same key. Each sees only its own, and the context after the fork is the one before it. |
| T17 | 12 | Attempts and waits for constant, linear and exponential backoff and for jitter, limits by count and duration, and `when` and `exceptWhen`, including ones that fail. |
| T18 | 16 | Filters by type, status and instance, `when` and `exceptWhen`, propagation, and an outer `try` that catches what an inner one or its handler lets through. |
| T64 | 3 | Three branches end in the orders 3-1-2, 2-3-1 and 1-2-3. The outputs stay in declaration order and no exported key leaves its branch. |
| T13 | 13 | Partly; see below. |

Notes on the evidence:

- The order in T12 is shown by letting two stages fail and seeing which error is reported.
- The waits in T17 are real. The upper bound has three seconds of tolerance for a busy
  machine, so a wrong delay is mostly caught by the lower bound. The
  [Python retry tests](../../tests/contract/test_retry_timing.py) check exact delays with a
  controlled clock.
- The branch delays in T06 and T64 come from retries, because Node does not support `wait`.

## Bridge status

Eleven tests are `executed` in the [bridge](../../resources/compatibility/coverage-bridge.json).
None is `verified`: that still needs a decision on what verifies a row.

T13 stays unmapped. It requires that unsupported expressions are rejected before the run.
A syntax error or an unknown function is, but `env` and `input` fail only when they are
evaluated, on all three engines, so earlier tasks have already run.
