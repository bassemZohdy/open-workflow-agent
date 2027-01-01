# S4-04 proposed tests on ADK, LangGraph Python and JavaScript

Recorded 2026-12-25, T13, T22, T55 and their field rows added 2026-12-26. This is a local development run
and not a conformance result. All tests except T22, T55 and their rows also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51940452337) at `8e38fd7`.

<a id="proposed-tests-run"></a>

## Run

Commands (Linux, Node 24.24.0), from `engines/adk` (extra `native`), `engines/langgraph`
(extra `sqlite`) and `engines/langgraph-js`:

```
OWA_TEST_REQUIRED_ENGINE=<engine> uv run --locked --extra <extra> --with pytest --with pytest-asyncio --with httpx pytest ../../tests/contract/test_proposed_tests.py ../../tests/contract/test_proposed_field_tests.py
npm test
```

[One shared fixture](../../tests/fixtures/proposed-tests.json) holds 222 cases for 28 of the
443 proposed tests and, in part, for [T23](#bridge-status). All 222 pass on ADK, LangGraph Python and Node. Each case states the
expected output or full error, the number of model calls, and the task history: which tasks
start, complete and fault, and in which order. Python reads the history from core's
lifecycle events and also checks that they begin and end with those of the workflow. Node
reads it from its native task events, except in T21 and T22: a run that listens is stored, and a stored run
cannot report native events. Inside a `fork` only the order within each branch is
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
| T08 | 4 | A `for` over 0, 1 and 100 items calls the same function for each, one after the other, and collects the results in order. ADK and Node refuse a workflow that requires the parallel `langgraph.send` extension. LangGraph Python has it, and `for` stays serial there. |
| T09 | 3 | A child gets its own input, context and ID, and its context does not reach the parent. Its error is caught in the parent with the child's ID and the full cause. A child that waits for a minute stops when another branch ends the workflow. |
| T10 | 3 | A workflow that runs itself for 3, 2, 1 and 0 has four different IDs and the right result, although a newer version with another result is registered. Without an end it stops at 32 levels. |
| T12 | 6 | The order input schema, `input.from`, task, `output.as`, output schema, `export.as`, export schema. The new context replaces the old one. |
| T14 | 1 | Two branches export the same key. Each sees only its own, and the context after the fork is the one before it. |
| T17 | 12 | Attempts and waits for constant, linear and exponential backoff and for jitter, limits by count and duration, and `when` and `exceptWhen`, including ones that fail. |
| T18 | 16 | Filters by type, status and instance, `when` and `exceptWhen`, propagation, and an outer `try` that catches what an inner one or its handler lets through. |
| T36 | 16 | Method, query, headers and body reach the server. The three outputs, with binary bytes as Base64. 2xx, 3xx and 4xx statuses with and without `redirect`, which is never followed. Limits of size and time, and a certificate that is trusted or not. |
| T46 | 41 | The largest safe integers pass as input, literal and result; the next ones are refused, before the run or as a fault that can be caught. Fractions, null against a missing value, Unicode text and key order agree. Every attempt of a request has the same key, and each step of a loop its own. |
| T63 | 3 | `exit` in a nested scope of a branch leaves only that scope. `end` there ends the workflow, two forks up as well: active siblings never complete, and neither their output nor their exported context is kept. |
| T64 | 3 | Three branches end in the orders 3-1-2, 2-3-1 and 1-2-3. The outputs stay in declaration order and no exported key leaves its branch. |
| T13 | 20 | `map`, `select` and `reduce`, and null, false, zero and empty values, give the same JSON and the same truth. Several results and no result are faults. Wrong syntax, unknown functions, the environment, input streams, time, diagnostics and process control are refused before the run; the same words as fields, keys or own definitions work. |
| T22 | 12 | `one`, `all` in the order of arrival, `any`, and `any` until a condition or until events. With an event missing, `all` and `until` do not complete. The event that ends an `any` is taken but is not part of the result. |
| T21 | 2 | An event with a source and ID that are already known counts once, and does not start an action again. All events here came before the listener. A [third case](#proposed-restart-run) has an event after cancellation. |
| T42 | 14 | Two exact versions of a function side by side, JSON and YAML, its data flow, the time limit of the caller that it names, and its failure at the calling task. A missing function, another version, a range and an undeclared catalog are refused before the run. A [Node test](../../engines/langgraph-js/test/function-catalog.test.ts) changes the function of a stored run, which then does not continue; [Python tests](../../tests/contract/test_catalog_bindings.py) show that the content is frozen and part of the fingerprint. A function cannot call another one, so there is no recursion. |
| T43 | 5 | An extension calls a function that the workflow also uses. Functions called by an extension are not extended, so nothing recurs without end. Extensions in a loop run for each item. Unknown names and transitions are refused before the run. |
| T73 | 5 | `all`, one type, several extensions of different types, `composite`, and tasks inside a function. |
| T74 | 8 | A condition that is true, false or fails, with and without `${ }`, its input and variables, and a skipped task. |
| T75 | 4 | The input of `before`, its order, and its effect through the context. A failure is that of the task. [More cases](#proposed-restart-run) have a kill within `before`. |
| T76 | 5 | The input of `after`, its failure, and its early end. A task that failed has no `after`. |
| T77 | 6 | `exit` in `before` takes the place of an HTTP call, which is never sent, and the next task runs. `end` ends the workflow. |
| T78 | 3 | Two extensions that can match the same task are refused before the run, because the specification gives no order. |
| T55 | 20 | The outcome of each [conflict](#schema-and-text-conflicts) between the schema and the text of the specification. |

Notes on the evidence:

- The order in T12 is shown by letting two stages fail and seeing which error is reported.
- The waits in T17 are real. The upper bound has three seconds of tolerance for a busy
  machine, so a wrong delay is mostly caught by the lower bound. The
  [Python retry tests](../../tests/contract/test_retry_timing.py) check exact delays with a
  controlled clock.
- T36 uses real requests to a local server. Python and Node each have their own server with
  the same scripted answers, and the cases also state which requests it gets.
- T09 names a "digest-pinned catalog". The language addresses a workflow by namespace, name and
  version, and an address cannot be registered twice with different content. A digest is not part of it.
- T46 also names all shared fixtures. Those of the JavaScript engine run on all three engines in their own
  test files; the cases here add what they do not state in one place. Numbers are compared by value, so
  `1` and `1.0` are equal.
- The branch delays in T06, T63 and T64 come from retries, because Node did not support `wait` then.

The cases of T42, T43 and T73 to T78 passed in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155885677) at `612a3b0`.

<a id="proposed-field-run"></a>

## One schema field per test

365 proposed tests, `P-AS001` to `P-AS365`, are each about one field of the official schema.
A valid value must be kept and have an effect, a wrong value must be refused, and a parent
test such as T12 must pass. [A second fixture](../../tests/fixtures/proposed-field-tests.json)
covers 207 of them, whose parents are T04, T06, T12, T17, T18, T22, T36, T40, T43 and T55:

- The definition that each language loads equals the written one.
- Two values of the field, or a value and no value, give two different outcomes. For most fields
  of an HTTP, OpenAPI, MCP or A2A call the server returns the request, so the outcome shows it. For 16
  rows one of the two is a refusal before the run. For `run: workflow` another workflow runs.
- The schema refuses values of the wrong type and, for most required fields, a missing one.

`P-AS290` is about an `until` inside an `until`. The schema allows no value for it, so the row shows that
every value is refused. `P-AS286`, the `data` of an event, has no wrong values, because the schema allows all.

These rows of the same parents are not covered:

| Rows | Reason |
| --- | --- |
| `P-AS269`, `instance` of a raised error | The row allows no ignored field, but the [specification](https://github.com/open-workflow-specification/specification/blob/v1.0.3/dsl-reference.md) requires runtimes to set it themselves and to ignore a written one. All three engines do. |
| `P-AS276`, `details` in an error filter | The packaged schema names it `detail`, which works. |
| `P-AS091` and `P-AS278`, `authentication` of an OpenAPI call and of an endpoint | The JavaScript engine has no credentials and refuses it. |
| `P-AS035` to `P-AS073`, `P-AS349` to `P-AS360` | AsyncAPI and gRPC calls, which the JavaScript engine does not have. |
| `P-AS108` to `P-AS111` | Methods for push notifications of an A2A call. All three engines refuse them. |
| `P-AS130`, `P-AS134` to `P-AS136` | MCP servers that run as a process, which it does not have either. |
| `P-AS131`, `options` of an MCP transport | The specification gives them no meaning, and all three engines refuse them. |
| `P-AS138`, `description` of an MCP client | The packaged schema has `version` instead. All three engines refuse a description. |
| `P-AS023`, `P-AS312`, `P-AS313`, `P-AS339` | External resources and catalogs, which it does not have either. |
| `P-AS165` to `P-AS196` | Scripts, shell commands and containers, and `return`, which it does not have either. |
| `P-AS337` | External schemas, for which the host supplies the content. |

`P-AS016` and `P-AS021`, named authentications and secrets, are refused by all three engines, so their rows show
the refusal.

<a id="schema-and-text-conflicts"></a>

## Conflicts between the schema and the text

T55 names four places where the packaged schema and the [text](https://github.com/open-workflow-specification/specification/blob/v1.0.3/dsl-reference.md)
of the specification disagree or leave something open. The schema file is not changed. These are the decisions:

| Subject | Conflict | Decision |
| --- | --- | --- |
| `evaluate` | The text requires `language` and `mode` and also names defaults. The schema requires neither. | Both may be absent, and the defaults `jq` and `strict` apply. Another language is refused as unsupported, another mode by the schema. |
| URI templates | The text allows only `{name}`, takes a dot as a part of the name and replaces a missing value with empty text. The format in the schema allows more, and the JavaScript validator's version of it no dots. | The text applies to the [addresses of calls](../workflow-expressions.md#templates-in-addresses). Other forms are refused before the run. |
| `certificate` authentication | The text names it without any property. The schema does not have it. | Refused by the schema. |
| Reference beside a definition | In the text, `use` and the schemes of an authentication can stand side by side, and `document` and `resource` of a data schema are each ignored if the other is set. The schema allows only one of them. | Refused by the schema. A function of the workflow cannot take the name of a call or of a catalog function either. |

No issue was opened in the specification's repository.

<a id="proposed-restart-run"></a>

## Workflows whose process is killed

T11, a detached child, T16, a workflow deadline, T19, a durable timer, T58, the winner of a fork, and parts of T21, late events, and of T75 and T76, extensions, need a
process that ends in the middle. [Thirteen cases](../../tests/fixtures/proposed-restart-tests.json) start a workflow in a process of
its own, kill it, and start the next process. In the five for T16 and T19 the workflow waits and the next
process starts some seconds later:

- A deadline that passed in between makes the workflow fail once, with the usual timeout error.
- A deadline that is still ahead ends the workflow when it would have ended without the kill.
- The workflow's own `catch` does not handle its deadline.
- A wait of 30 seconds ends 30 seconds after the start, not after the restart.
- The model call before the wait is not repeated. A third process finds the same outcome and runs nothing.

In the four for T58 the process is killed right after it stored which of two competing branches won:

- The branch that finished first stays the winner, though it is declared last. The other one has a model
  call that never ends, and that call is neither awaited nor sent again.
- The same holds for a winner whose output is null, and for a branch that fails first: its error ends the workflow.
- If both branches finish at once the first declared one wins on all three engines. Nothing promises that.

In the one for T21 a workflow that listens is cancelled, and then its event arrives. The workflow has ended with
`invocation_cancelled` and stays so in the next process; the task after the listener never runs. What happens to early,
repeated and late events is the policy of this runtime. The specification does not define it.

In the one for T11 a workflow starts another one with `await: false`. It ends at once with its own input as the output, and
its child waits. The process is killed, and the next one finishes the child, which has its own input and output. The child is a run
or invocation of its own that names its parent. The model call before the kill is not repeated.

In the two for T75 and T76 an extension calls a model, waits and calls it again, before or after the extended task. The process is
killed during the wait. The next one goes on with the wait, and no call is repeated.

Stopping the other branch does not undo what its calls did elsewhere.

[Python](../../tests/contract/test_proposed_restart_tests.py) runs them on ADK and LangGraph. The engine
continues a waiting workflow by itself, and the test asks it to resume one that was killed after a decision.
Exactly one end of the workflow is reported.
[Node](../../engines/langgraph-js/test/proposed-restart-tests.test.ts) continues when the host starts the run again.
The cases fail if the JavaScript engine forgets the stored due time, start time or decision. T19 also names worker leases
and failover, which these cases do not cover, and a wait of 60 seconds, which is 30 here.
The eleven without extensions also pass in [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51982419120) at `c5507f3`.

T26 and T57 kill the process after an outside call took effect and before its answer was stored. They
expect the call to be settled through its idempotency key. All three engines let the run fail as unresolved
instead and do not repeat the call, so the two stay unmapped.

<a id="proposed-boundary-run"></a>

## Events at every boundary of the storage

T59 wants a crash at every boundary between the storage of events and the checkpoints. [Five cases](../../tests/fixtures/proposed-boundary-tests.json)
have a workflow that listens for two events. The first comes before the run, the second while the workflow waits, and then the
first once more. Each case runs once for every commit to SQLite, which is 30 to 60 times on a Python engine:

- The process stops abruptly just before the commit, and the next one gets both events again. The workflow ends once, with
  each event once. Two more cases have the listener in a `do` within a `try` and in an extension (T75).
- Nothing is killed, and the second event arrives at the commit. The workflow never misses it.
- The waiting workflow is cancelled, and the process stops. Once the cancellation is stored, no event continues the workflow.

On ADK and LangGraph a workflow that stopped before its first checkpoint is refused, and has to be started again. The new run
gets both events. The JavaScript engine continues such a run, because the same call starts and continues it.

These cases found two errors on LangGraph. Both are fixed, and a case fails without each fix:

- If the process stopped after the result of a task was stored, but before the next checkpoint, the resumed workflow ended
  as completed and skipped all tasks that were left.
- If it stopped just before the first step of a nested scope, such as the body of a loop or of a `try`, the workflow
  could never be resumed.

The same stops, without events, were also tried once on ADK and LangGraph with loops, a retry, a `fork` and a child
workflow, and on ADK with a `wait`. This is not committed. All continued with the right result, except that a workflow whose
child was running fails as unresolved, like one that stops during a [call](#proposed-restart-run).

The stops were also tried on LangGraph with PostgreSQL. This found a third error, which SQLite and ADK had too: after a stop
during the creation of the engine's tables, the database refused every workflow for good. [A test](../../tests/contract/test_native_setup_recovery.py)
covers it on both engines with SQLite and PostgreSQL. A database in which a table is missing but another one holds data is
still refused.

[Python](../../tests/contract/test_proposed_boundary_tests.py) runs the cases on ADK and LangGraph, and
[Node](../../engines/langgraph-js/test/proposed-boundary-tests.test.ts) on the JavaScript engine, where the storage stops working
at the chosen write. They passed locally on 2027-01-01 and in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155885677) at `612a3b0`. They do not cover PostgreSQL.

<a id="proposed-identity-run"></a>

## Identities after a restart

T65 wants identities that do not change when a workflow is resumed. In [its case](../../tests/fixtures/proposed-identity-tests.json)
a workflow starts a child that starts itself once more, and the process stops while the innermost one waits. Two copies of the
storage are then continued separately, and they have to agree:

- Each workflow keeps its invocation ID, session, parent and fingerprint.
- Both copies send the same HTTP requests with the same idempotency keys. A retry repeats the key of its call. Each iteration
  of a loop and each level of the recursion has a key of its own.
- The innermost workflow fails. Only the handler around the call of it catches this, with the place of the call and the
  place of the original error.

On ADK and LangGraph the engine's own reference of an execution also stays the same, and it is neither an invocation ID nor
an idempotency key. The JavaScript engine does not report such a reference.

[Python](../../tests/contract/test_proposed_identity_tests.py) runs the case on ADK and LangGraph, and
[Node](../../engines/langgraph-js/test/proposed-identity-tests.test.ts) on the JavaScript engine. It passed locally on
2027-01-01 and in [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53134047174) at `02fbf9c`. PostgreSQL is not covered.

<a id="proposed-schedule-run"></a>

## Schedules whose process is killed

T25, scheduling, and T60, the creation of scheduled runs, are [nine cases](../../tests/fixtures/proposed-schedule-tests.json) with
two or three processes each. The test has a clock of its own, which it sets forward between processes. The time zone
of the machine is another one than that of the schedule. The five for T25:

- `every` 10 seconds starts runs that take 15, so they overlap. A kill between two of them changes no start.
- `after` 10 seconds starts the next run 10 seconds after the last one ended, also if a kill came in between.
- `cron` at 9:00 means 9:00 in UTC in one case and in Dubai in the other, before and after two restarts. The days
  that no process saw are made up.
- `on` two events starts a run for each complete pair. The first event comes before a kill and the second after it. An
  event that comes twice counts once.

These five also cover the field tests `P-AS007` and `P-AS024` to `P-AS027`, `schedule` and what it can hold: each case shows
the effect of its field, and the schema refuses wrong values of it.

In the four for T60 the process is killed when a run is due but not yet created, or when it is created but has not begun, for
`every` and for `after`. Then 67 seconds pass. Each slot leads to one run:

- `every` makes up all missed slots, which is the policy of this runtime, and then keeps its times. Runs that were due
  when a process was there begin within 4 seconds, the bound of these cases.
- `after` starts one run and counts from its end.

At the end the schedule is cancelled. Runs that have ended stay completed, and those that go on are cancelled.

[Python](../../tests/contract/test_proposed_schedule_tests.py) runs them on ADK and LangGraph, and
[Node](../../engines/langgraph-js/test/proposed-schedule-tests.test.ts) on the JavaScript engine. They
passed locally on 2026-12-26 and in [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51976362278) at `5b73d9e`.

<a id="proposed-tenant-run"></a>

## Events of several tenants

T20, the correlation of events, is [four cases](../../tests/fixtures/proposed-tenant-tests.json) with runs and events of
different owners. An owner is the tenant that the runtime authenticated. The runs wait, events arrive, the runtime stops and
starts again on the same storage, and more events arrive:

- An event with the right order number resumes the run of its own owner, and never that of another owner or of nobody.
- Without `expect` the first event binds the run to its order. After the restart an event of the other order changes nothing.
- The same source and ID in the events of two owners are two events.
- An owner that is only named inside the event does not count.

[Python](../../tests/contract/test_proposed_tenant_tests.py) runs them on ADK and LangGraph, and asks the engine to resume
the waiting runs after the restart. [Node](../../engines/langgraph-js/test/proposed-tenant-tests.test.ts) starts them again.
They passed locally on 2026-12-26 and in [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51999679078) at `7f14021`. The cases do not cover limits per tenant or a deployment for several tenants.

## Bridge status

240 tests are `executed` in the [bridge](../../resources/compatibility/coverage-bridge.json).
None is `verified`: that still needs a decision on what verifies a row.

T23, the reading of events, stays unmapped although seven cases of it are in the shared fixture since 2027-01-01.
JSON, text and binary events keep their content with `envelope` and `raw`, and `foreach` runs its tasks with the
item, position, output and export of each event. But a binary event, which has `data_base64`, is null when it is read
as `data`, which is the default. All three engines agree, and nothing says whether this is its correct projection.

T07, a race between fork branches, stays unmapped. It wants the specification or its conformance
tests to decide what a failing branch does, and neither says so. On all three engines the first
outcome wins, also if it is a failure; 40 [shared cases](../s4-03-javascript-execution-acceptance.md#competing-branches)
cover this.

T13 requires that unsupported expressions are rejected before the run. Since 2026-12-26 this
includes [disabled functions](../workflow-expressions.md) such as `env` and `input`, which failed only when they were
evaluated before.
