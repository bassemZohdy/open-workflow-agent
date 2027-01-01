# S4-02 native stream observations

## Agent tool calls candidate — 2027-01-01

`langgraph.streams.tools@1.0.0` reports when an agent's tool call starts and whether it
completed or faulted. Earlier text here said that only LangGraph JavaScript has a `tools`
stream mode. That was wrong: the pinned LangGraph Python 1.3.6 has it too.

Core provides an engine-neutral observer around the common tool boundary, after the
authorization check. LangGraph drives the SDK's tool callbacks with the public tool name
only, so arguments, results and errors never enter the SDK stream. The
[guide](native-streams.md#agent-tool-calls) lists what is not published.

Local Linux evidence at `7ccd8ca`, with PostgreSQL 16:

| Selection | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Native streams, SQLite and PostgreSQL | 590 | 0 | 1 |
| Agent, tool and admission tests, LangGraph | 252 | 0 | 92 |
| Agent, tool and admission tests, ADK | 266 | 0 | 92 |

The skipped stream case needs LiteLLM, which this environment did not have. The other skips
are cases of the engine that is not installed. ADK rejects the profile before an invocation
starts. Two later tests, on both stores, cover a process that stops after a tool call and a
replay from a checkpoint: a finished call is not repeated or reported again. Tool output
deltas are not projected. The JavaScript component reports the same events on 12 new
[shared cases](s4-03-javascript-execution-acceptance.md#native-events).

All six hosted workflows pass at `02fbf9c`: [CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53134047174), [PostgreSQL](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53134049271), [external sandbox](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53134051513),
[Agent Framework](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53134053321), [docs](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53134055119) and [security](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53134057138). T50 and S4-02 stay open.

## All modes together — 2026-12-25

One workflow now declares every stream profile at once, with two nested model calls and
a private channel. This is the input that T50 describes. Three tests, each on SQLite and
PostgreSQL, check that:

- all events appear in one exact order, a single mode gives the same events as its part of
  `all`, and a reader can continue between two fragments of a message;
- no event shows the channel, its content or an SDK identifier, although an authorized
  state read does show the channel;
- the lifecycle stream reports the same tasks in the same order, and never model text;
- a reader that takes nothing does not hold up the workflow. It is told that it fell behind,
  and can then continue without a gap;
- after a wait, nothing that had finished is reported again and no model call is repeated.

T50 and S4-02 stay open. This is local evidence. On this date the `tools` mode was still
missing; the section above adds it.

## Model message text candidate — 2026-12-24

`langgraph.streams.messages@1.0.0` reports model answer text while a completion
is running. Core provides an engine-neutral text observer, withholds credentials
split across fragments and assembles streamed LiteLLM responses into the
existing validated shape. LangGraph reports the fragments through the SDK's own
messages stream. Provider streaming is requested only while a declared
observation is retained. An interrupted provider stream is an uncertain outcome,
not a partial answer. The [guide](native-streams.md#model-message-text) lists the
data that is not published.

Local Linux qualification used a frozen clone of `d96df9b` and PostgreSQL 16:

| Selection | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Repository tests, in two shards | 6848 | 4 | 3498 |
| Native streams, SQLite and PostgreSQL | 486 | 2 | 0 |
| Lineage branch, SQLite and PostgreSQL | 298 | 0 | 36 |
| Lineage Send, updates and generations, both stores | 76 | 0 | 60 |
| State replay, both stores | 106 | 0 | 28 |
| LangGraph native and shared contracts | 2788 | 3 | 1760 |
| ADK native and shared contracts | 2362 | 3 | 1553 |
| Compatibility kit, each engine | 96 | 0 | 0 |

Combined root coverage is **90.29%** against the unchanged 90% gate. No single
frozen source passed every case. The failures and their follow-up are:

- One stream case, on both stores, still used `messages` as its unsupported mode.
  The test now checks that an undeclared `messages` filter returns no data and
  that `tools` is rejected. It passes on both stores.
- An MCP pagination case failed intermittently because its SDK fixture recorded a
  request after sending the response. The fixture now records it first
  (`38aa2fe`). Twelve repeated selections and both engine contract files pass.
- One sandbox cancellation case and two `jq` sandbox cases require a non-root
  user, because the sandbox refuses process-count limits for root. Both files
  pass as a non-root user (30 cases). The engine runs report the `jq` cases again.
- One durable-event recovery case, in each engine run, reads a historical commit
  missing from the shallow clone. After fetching that commit, the file passes on
  both engines (5 passed and 15 skipped each).

The follow-up changes touch only tests and documentation. Repository and contract
runs had no PostgreSQL URL, which accounts for most of their skips; the lineage
and replay skips are parameter combinations assigned to another case. Not run
in that local pass: Windows, container images, the JavaScript engine, the
dependency audit and hosted workflows.

Hosted qualification at `ed70e43` passes [CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665334897)
(23 jobs; root 6862 passed at 90.35% coverage, LangGraph contracts 2795, ADK
contracts 2369), [PostgreSQL CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665337554)
(19 jobs), [External Sandbox](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665342184),
[Agent Framework](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665344573)
and [Docs](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665346735).
[Security](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665339907)
failed there on two newly published advisories, for pypdf and sqlparse. The fix,
`0cf9ed8`, passes [Security](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665793785).

Source `5f7b971` is the first to pass all six workflows:
[CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673614007) (23 jobs; root 7078 passed at 90.35% coverage, LangGraph
contracts 3002, ADK contracts 2576),
[PostgreSQL CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673616366) (19 jobs),
[Security](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673619034),
[External Sandbox](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673621655),
[Agent Framework](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673624054)
and [Docs](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673626754).

Tool-call and provider metadata chunks and the remaining T50 criteria stay open. No full
S4-02 or release acceptance is claimed. The JavaScript component now reports the base,
task, message and custom events of this profile to its host, with 92 shared runs and 162 shared
declarations; its [own record](s4-03-javascript-execution-acceptance.md#native-events)
lists the differences.

## Events of workflow functions — 2026-12-25

An observation of a workflow that calls a function from `use.functions` ended with a
failure when the function started, while the workflow itself ran normally. The event log
accepted only references below `/do`, and the tasks of a function are below
`/use/functions`. It now accepts both and still rejects every other reference. Ten shared
runs cover value, update, task and message events of functions, including nested calls,
forks, loops, caught errors and timeouts. Subgraph events still require direct nested `do`
scopes, so a workflow with functions cannot require them. This is local evidence.

## Two direct loops per protected body candidate — 2026-11-19

Six temporary admission-bypass probes passed on SQLite and PostgreSQL in
529.00 seconds, covering two sequential two-item loops in `try`, a caught error
after both loops, and two loops in `catch`. Each case checked every explicit
wake, the exact model-call count and public observations for both loops. These
probes used the previous runtime gate and do not qualify changed admission.

The candidate admits at most two direct literal loops per protected body.
Each loop retains its 32-item bound, so a body has at most 64 direct loop
occurrences. Three sibling loops, nested loops inside the body, alternating
loop/protected nesting and retries remain rejected. The regression matrix now
covers both one- and two-loop forms, empty/maximum admission, unrelated waits,
interruption identity corruption, selected-checkpoint replay and actual process
exit. The hosted stream job also requires the new boundary witness.

The replacement Windows selection passed **100 cases with zero skips** in
2225.54 seconds. The frozen-image Linux selection passed **600 cases with zero
skips** in 2510.06 seconds: the complete 439-case stream selection, including
all 62 required hosted witnesses, plus the 161 shared checkpoint, fencing,
native-state consistency and retry/error-context cases. This includes abrupt
process exit for the one- and two-loop `try`, caught-error and `catch` shapes.
Two actual ADK admission cases and the six inventory/CI guards also pass.

Linux uses the private test image
`sha256:d4579c7e641446518382a7cf2c4482d8da9bc40542e80dd65d747fbc5acb03a6`,
built with the repository's locked native dependencies. It runs without root,
with a read-only root filesystem, dropped capabilities, no new privileges,
two CPUs, 2 GiB memory and a bounded temporary filesystem. Dependencies are
installed at image build time. Windows and Linux use separate fresh PostgreSQL
databases. All **769 copied source inputs remain unchanged** through the Linux
run. Reports and manifests are retained in
`tmp/status-20261119-sibling-candidate-final.xml`,
`tmp/status-20261119-linux-evidence/` and their corresponding logs.

The first candidate attempt was intentionally stopped after initial admission
checks to normalize older formatting in four touched Python files; it is not a
completed validation. After both replacement runs finished, the repository-wide
format check identified four more pre-existing formatting gaps in the graph,
subgraph saver and two test files. Those were normalized separately. Parsed
syntax is identical before and after all eight formatting changes; the final
production logic change is only the loop admission bound and its diagnostic.
Repository-wide lint and formatting now pass. Strict typing over 194 source
files passes. No broader S4-02, T50, repository/release or hosted acceptance is
claimed for this candidate; exact-source hosted qualification remains pending.

The corrected frozen source `8d791dc9d8aa189d77ad06a5b346ee0809086b4a`
passes [all 19 hosted PostgreSQL jobs](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/44540503978).
Its native-stream job passes **439 cases with zero skips** in **1630.96 seconds**,
including all 62 required witnesses. Security, external sandbox, optional
Framework and docs also pass. Full repository qualification remains open:
root coverage is 89.20% against the unchanged 90% gate, and the Windows
expression/admission job reached its aggregate limit. The
[status audit](validation-history/project-status-2026-11-19.md) retains both
frozen attempts and the common-boundary/Windows follow-up. This qualifies the
finite PostgreSQL stream profile, not full T50/S4-02 or release readiness.

## Bounded loops inside try/catch candidate — 2026-11-03

An admission-bypass probe with targeted interruption resume passed four
SQLite/PostgreSQL cases for a loop in `try`, including a later caught error;
two further probe cases passed for a loop in `catch`. The candidate permits a
single direct literal loop within a protected body and retains the existing
loop and operation bounds. Nested loops inside that body, alternating
loop/protected nesting and retries remain rejected. An initial focused source
selection passed 22 cases with zero skips on both stores, and six replay cases
passed. The gate was then narrowed to reject multiple sibling loops in a
protected body. The revised source passed 32 focused cases with zero skips on
both stores, including unsupported admission, unrelated waits, interruption
identity corruption, replay and actual process exit. The complete revised
stream selection then passed 407 cases with zero skips on SQLite and
PostgreSQL, including all 61 required CI witnesses. The
[hosted PostgreSQL workflow at `e553f80`](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41549454558)
passed all 19 jobs. Its native-stream job passed **407 cases with zero skips**
in 671.12 seconds. Native recovery, lifecycle recovery, lineage controls,
generations, Send, replay, branch, common storage, both production container
persistence checks and matched benchmarks also passed in that workflow.
This qualifies the finite source profile; broader stream shapes, full T50,
full-repository and release acceptance remain separate.

The first full selection stopped after 230 passes when the existing
PostgreSQL repeated-scope restart worker exceeded its 60-second test bound.
The exact case passed on a fresh database in 52.47 seconds of test execution.
Multi-wait restart shapes now use the existing 180-second nested-worker bound;
the original 60-second bound remains for single-wait direct and try shapes.
The full selection passed with this corrected harness as recorded above.

The first shared recovery selection stopped after 23 passes when a PostgreSQL
checkpoint-recovery case exceeded its existing 10-second wait bound. The exact
case passed on a fresh database (12.38 seconds total test run). A later local
shared attempt (`tmp/protected-loop-shared-5.xml`) stopped after 49 passes when
the PostgreSQL successful-null-resume witness exceeded its ten-second bound.
That local attempt remains a failure, independently of the successful hosted
workflow.

### Status audit and shared recovery follow-up — 2026-11-19

The hosted run above finished on 2026-11-03 and was independently inspected
during this audit. Its successful conclusion had not yet been reflected in
`PROJECT.md`, `TODO.md` or the feature tracker; those records now agree. No
unchecked task or research row is promoted.

Runtime and test inputs remain unchanged from `e553f80`. A fresh Windows
selection with the locked native SDK, a selector event loop and a dedicated
local PostgreSQL service passed **161 cases with zero skips in 615.73 seconds**:

- `tests/contract/test_checkpoint_recovery.py`
- `tests/contract/test_native_checkpoint_fencing.py`
- `tests/contract/test_native_state_consistency.py`
- `tests/contract/test_retry_error_context.py`

The selection requires the real LangGraph engine through
`OWA_TEST_REQUIRED_ENGINE=langgraph` and selects both SQLite and PostgreSQL.
The report and log are retained as `tmp/status-20261119-recovery-complete.xml`
and `tmp/status-20261119-recovery-complete.log`. A preceding cold attempt stopped
on the first SQLite wait's ten-second bound; its failed report is retained as
`tmp/status-20261119-recovery.xml`. Both that exact SQLite case and the earlier
PostgreSQL successful-null-resume case then passed separately in 10.78 seconds
total (`tmp/status-20261119-exact-recovery.xml`). The complete successful run
uses the original bounds and assertions; no timeout or runtime change was made.
The six inventory/stream CI guards and relative Markdown link validation pass.

## Try/catch inside bounded loops candidate — 2026-11-02

A test-only admission bypass and targeted interruption resume exercised a
protected task inside a two-item loop with and without caught errors, including
repeated waits and model-call counts. After correcting a fixture that reused
the reserved loop index name, four SQLite/PostgreSQL probe cases passed. The
runtime candidate then passed the same four cases without the bypass. It admits
the existing finite `try`/`catch` profile inside supported literal loops and
uses the verified targeted wake when a protected scope is nested in a loop.
A focused selection then passed 18 cases with zero skips on both stores,
covering one and three loop levels, unrelated waits, rejected retries and real
process exit. Six replay cases then passed with zero skips across both stores,
including caught-error paths with and without an enclosing loop. Nested child
scopes inside `try`/`catch` and retries remain rejected. Four further cases
passed on both stores, rejecting mismatched interruption identities for both
nested-loop and loop-protected waits. The complete stream, projection, saver,
lineage and core-transport selection passed 375 cases with zero skips and
included all 58 hosted-job witnesses. The first shared recovery attempt stopped
after seven passes when a PostgreSQL resume exceeded its existing ten-second
test bound; the exact
case passed on a fresh database. A complete fresh checkpoint, fencing,
native-state and retry/error-context rerun then passed 161 LangGraph cases with
zero skips on both stores. The
[hosted PostgreSQL workflow at `366928b`](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41519854401)
passed; its native-stream job passed 375 cases with zero skips in 540.35 seconds.

The prior 351-case hosted stream job took 748.9 seconds within a 15-minute
step limit. Because the added cross-store nested-wait and restart matrix is
materially larger, the candidate increases that step limit to 25 minutes and
the enclosing job limit to 30 minutes; the prior timing result is retained.

## Try/catch subgraph observation candidate — 2026-11-02

An admission-bypass probe mapped direct `try` and `catch/do` scopes to existing
private checkpoint identities. A successful `try` passed, but a caught failure
initially faulted because the SDK assigned its catch a second logical namespace
occurrence. A test-only saver that accepted that occurrence restored execution,
and a test-only projection made both success and catch observable on both
stores. A further probe passed four SQLite/PostgreSQL wait-and-resume cases
without repeating model effects. None of these probes changed admission.

The candidate admits only direct `try`/`catch` bodies containing `set`, `call`,
`wait` or `raise`, with no retries or nested child scopes. The catch checkpoint
binding and public projection restrict any numeric occurrence suffix to `1`,
preserving separate physical checkpoint identities and omitting SDK identifiers. Focused
source tests passed 42 cases with zero skips across both stores, including
admission rejection, waits, effect counts and actual process exits. Four
additional SQLite/PostgreSQL cases passed completed-try and caught-error replay
without repeating the retained model effect; four passed repeated scope
occurrences. The complete stream, projection, saver, lineage and core-transport
selection passed 351 cases with zero skips and included all 56 hosted-job
witnesses. The shared checkpoint, fencing, native-state and retry/error-context
selection passed 161 LangGraph cases with zero skips on both stores. The
[hosted PostgreSQL workflow at `2604b12`](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41500532506)
passed; its native-stream job passed 351 cases with zero skips in 748.9 seconds.

## Native message-stream investigation — 2026-11-02

A local pinned-SDK probe using a deterministic LangChain chat model confirmed
that `messages` mode emits individual content chunks alongside native node,
checkpoint and scheduling metadata. The production common `Model` contract
returns a completed response, while the configured LiteLLM provider explicitly
rejects streaming. The probe therefore does not qualify a workflow feature or
demonstrate provider recovery. A future source profile must establish a real
bounded streaming provider path, strip private metadata, preserve authorization
and uncertain-outcome handling, and prevent literal credential disclosure
across chunk boundaries before exposing observations. No message capability is
advertised by this investigation. A deterministic split-literal probe showed
that applying the existing whole-value credential guard independently to each
chunk misses a credential split across chunks; applying it to the reassembled
value removes the literal.

## Three-level literal nested-loop candidate — 2026-11-02

An isolated admission-bypass probe exercised three nested literal loops with
four waits and resumes on SQLite and PostgreSQL. The candidate adds a bounded
third level, preserving the 64-occurrence limit at every nested depth and
rejecting deeper, dynamic or oversized shapes. A focused selection passed 34
cases with zero skips across both stores, including the limit, unsupported
admission and a real process exit. Completed-loop replay evidence then passed
on both stores. The full source-matched stream, projection, saver, lineage and
core-transport selection passed 325 cases with zero skips and included all 51
hosted-job witnesses. The first shared recovery attempt stopped after 21 passes
when a PostgreSQL resume exceeded its existing ten-second test bound; the exact
case passed on a fresh database. A complete fresh recovery rerun then passed
144 LangGraph cases with zero skips across both stores. The
[hosted PostgreSQL workflow at `4205f55`](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41486574902)
passed; its native-stream job passed 325 cases with zero skips.

## Two-level literal nested-loop candidate — 2026-11-02

The in-progress candidate admits at most two nested literal `for` levels, each
limited to 32 items. The outer item count times the sum of its inner item counts
cannot exceed 64; inner bodies admit `set`, `call` and `wait`, with no additional
child scopes. Dynamic arrays, deeper loops and larger products remain rejected.
When multiple SDK interruptions are retained, the adapter uses the validated
pending interruption's internal identifier to target the known wake. The ID is
not exposed in the public observation or checkpoint contract.

The earlier untargeted nested-loop probe reproduced an ambiguous-resume fault;
the same four-wait probe passed on SQLite and PostgreSQL after test-only targeted
resume. The runtime candidate passed 15 focused SQLite cases, including four
waits, the 64-occurrence limit, unsupported admission and a mismatched internal
interruption identity. The corresponding nested execution and 64-occurrence
boundary cases also passed on PostgreSQL. The full source-matched selection and
hosted qualification are in progress.
The first PostgreSQL process-stop run passed 37 preceding cases but its
four-wait worker exceeded the single-wait harness's 60-second limit. The nested
case now has a separate 180-second bound; the original 60-second bound remains
for the smaller cases. The corrected fresh-process test passed on both stores
without skips or repeated model calls.
The first nested replay attempt on PostgreSQL exhausted the test fixture's
default five-second state/replay bound. That specific, larger replay case now
uses the supported 30-second bound and passed on a fresh PostgreSQL database;
the initial timeout is retained separately.
An initial full selection then stopped after 121 passes when an existing task
stream replay history read hit the same five-second fixture bound. That
semantic integration test also now uses 30 seconds; dedicated timeout tests and
production defaults are unchanged.
Six subsequent cases passed with zero skips across both stores, covering
sequential sibling loops and both single- and nested-loop replay evidence.
The shared LangGraph checkpoint and fencing contracts passed 80 cases with zero
skips on both stores for the two-level runtime candidate.
Six additional cases passed on both stores, covering unrelated waits with the
nested loop executed or skipped and coexistence with task, checkpoint, debug,
custom, values and updates observations.
An initial full selection was stopped after its 23% progress marker when review
identified quadratic scans across unrelated scopes. A local synthetic scan of
8,000 sibling loops took about 5.9 seconds with the pairwise check and 0.006
seconds with ancestor traversal. Admission and execution setup now inspect
actual reference ancestors. The revised source passed 51 focused cases with
zero skips across both databases, including admission, nested loops, bounded
iteration, sibling waits, malformed interruption IDs, replay and process exit.
An earlier full-run report also recorded a process-recovery profile mismatch;
that report does not qualify the revised source. A fresh shared checkpoint,
fencing and native-state consistency selection passed 144 LangGraph cases with
zero skips across SQLite and PostgreSQL on the revised source. A fresh complete
stream, projection, saver, lineage and core-transport selection then passed 311
cases with zero skips on both stores and included all 49 hosted-job witnesses.
The previously failing process-recovery profile case passed in that full run.
The [hosted PostgreSQL workflow at `709af1e`](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41473886505)
also passed; its native-stream job passed 311 cases with zero skips.

## Bounded literal loop candidate — 2026-11-02

The candidate extends the subgraph profile to a `for` task with an explicit
literal array of at most 32 items, no `while` condition and no descendant child
scope inside its body. `try`/`catch` scopes, including retries, are not admitted.
The loop body is limited to `set`, `call` and `wait` tasks.
SDK occurrence suffixes are mapped to the corresponding
existing private scope checkpoint, with strict thread, namespace and suffix
validation. Projection validates and removes the suffix before exposing the
public workflow task reference. Dynamic or larger loops, nested child scopes
inside loops and fork scopes remain rejected before execution.

The initial SDK probe failed on the second loop occurrence because its logical
namespace gained an occurrence suffix. A test-only translation passed simple
SQLite/PostgreSQL loops with and without waits. A deeper nested-loop probe with
waits faulted on ambiguous SDK interruptions while the same workflow passed
without the experimental streaming profile; that earlier revision rejected the
deeper shape. The later targeted-resume candidate is described above.
The initial runtime candidate passed 67 focused cases with zero skips across
both stores, covering root and nested-parent loops, waits, 32 items, admission,
process exit, saver identity and projection. Four additional SQLite/PostgreSQL
cases passed checkpoint-history pagination and replay evidence. The loop-body
admission gate was then narrowed to `set`, `call` and `wait`, so those earlier
results are not an exact-source qualification of the final gate. The first
32-item test lost its earliest event to its deliberately small retention buffer;
the corrected full-sequence test uses a sufficient buffer and preserves the
normal bounded-retention contract. After narrowing the admission gate, a fresh
complete stream, projection, saver, lineage and core-transport selection passed
284 cases with zero skips on SQLite/PostgreSQL and satisfied all 42 hosted-job
witness names. The source-matched hosted native-stream job at `24ee552` also
passed 284 cases with zero skips, and its complete GitHub PostgreSQL workflow
finished successfully.
This does not complete T50 or S4-02.
An early full run was deliberately stopped after seven passing cases while retry
admission was reviewed; it is not counted as a pass. An initial direct `retry`
test was rejected by the official schema, so the admission test uses a valid
`try`/`catch` retry scope instead.
The first shared checkpoint selection stopped after 31 passes when one
PostgreSQL wait setup exceeded its ten-second test timeout. That exact case
passed on a fresh database; a fresh complete checkpoint and fencing selection
then passed 80 cases with zero skips across SQLite/PostgreSQL.

## Direct nested subgraph source profile — 2026-11-02

The opt-in `langgraph.streams.subgraphs@1.0.0` source profile projects SDK
child updates using public workflow scope and task references. A scoped saver
maps the SDK's logical namespace to the existing physical child checkpoint
identity. The profile requires the base stream capability and rejects loop and
fork child scopes at admission. Projection accepts at most 32 nested scopes;
invalid SDK events end observation without stopping workflow execution. Events
contain task data and share the original-owner stream authorization boundary.
They are observations, not evidence that a business effect committed.

Sixteen focused SQLite/PostgreSQL cases passed without skips, covering one and
two nested levels, resume without repeating a model call, owner isolation,
cursor behavior, physical checkpoint identity, unsupported scope admission,
and a real process exit. A separate ten-case run passed without skips on both
stores: four nested replay/branch cases exercise retained effects and lineage,
and six saver binding checks reject mismatched checkpoint identities. An early
lineage attempt failed because the test setup duplicated an authorization action;
after correcting it, a second attempt detected a changed runtime profile when
source was edited during the run. The clean rerun above used a stable snapshot.
The ADK required-extension rejection matrix passed eight cases. This is a finite
source profile, not full T50, broader repeated or competing subgraph support,
full hosted workflow qualification, or completion of S4-02.

Follow-up repeated-scope checks exposed an existing interruption lifecycle bug
with and without the subgraph profile. After a child wait resumed, a backward
route to the same parent task reused its already-consumed interruption marker,
causing an extra waiting segment before the next occurrence. The adapter now
consumes that marker once. Six focused SQLite/PostgreSQL cases pass for repeated
child checkpoints and consecutive waits, with and without the profile, and four
fresh-process cases pass for single and repeated waits without repeating effects.
The first Windows PostgreSQL process-stop attempt used a Proactor event loop in
the test worker and was rejected by the established preflight; the worker now
selects a supported event loop. Wider regression and hosted checks for this
follow-up remain separate from the frozen `2b263f9` evidence.
The shared LangGraph checkpoint and fencing contracts also passed 80 cases on
SQLite/PostgreSQL without skips after the marker-consumption correction.
The repeated-timer and actual process-stop selection passed 12 cases on both
stores without skips after correcting the Windows worker's loop selection.
The broader LangGraph durable-timer contract selection passed 26 cases on both
stores without skips, covering manual and due wakes, retries, cancellation and
deadline behavior.
The source-matched hosted native-stream job at `e1995c5` passed 239 cases with
zero skips, and its complete GitHub PostgreSQL workflow finished successfully.
An initial broader stream run for the follow-up stopped after 71 passing cases
when a PostgreSQL replay-target state read timed out. Both backend variants
passed in an isolated rerun, then a fresh complete stream/projection/saver/core
selection passed 192 cases with zero skips. The same process-stop worker also
passed its ten ADK cases on both stores without skips.

A combined stream, SDK boundary, saver, nested lineage and core transport run
passed 223 cases with zero skips against SQLite and PostgreSQL. The additional
malformed-projection tests were added after that run started and passed in
separate focused runs. The hosted job includes these cases as required witnesses.
The source-matched GitHub Actions native-stream job passed 231 cases at
`2b263f9`, with zero skips and required-witness gates enforced. Its wider
workflow ended cancelled, with the native-state-branch job cancelled; it is not
a full green workflow result. The earlier frozen `f0f29a5` PostgreSQL workflow
completed successfully.

Malformed child namespaces and public projection shapes are independently
rejected by focused tests. The shared LangGraph checkpoint checks passed 40
SQLite cases; their 40 PostgreSQL cases were skipped in that run. The tracking
guard initially rejected a changed full-feature status without completion
evidence; the status was restored to pending and the tracking checks passed.

## Native subgraph namespace boundary — 2026-11-02

The earlier runtime's independently configured child scope preserves its
separate thread and empty checkpoint namespace, but a direct SDK
`subgraphs=True` probe does not propagate that child's events to the parent
stream. Conversely, inheriting the SDK parent context propagates nested events
but stores the child checkpoint under the SDK's generated non-empty namespace;
the current child checkpoint lookup no longer finds it. Simply enabling
`subgraphs=True` or inheriting the context therefore cannot qualify the
existing recovery contract.

The test-only prototype in
[`test_native_subgraph_sdk_boundary.py`](../tests/langgraph/test_native_subgraph_sdk_boundary.py)
translates the logical SDK namespace to the existing physical empty namespace
for a simple child graph. Eight cases passed with zero skips on SQLite and
PostgreSQL, including a fresh saver reopening the child checkpoint, a
pending-write round trip and one SDK interrupt/resume without repeating a
deterministic callback. This was feasibility evidence, not the runtime profile
above. A later focused check also passed a basic `alist`
history and `before` pagination round trip on both stores. Its first attempt
incorrectly listed with a selected checkpoint ID and returned one item; the
corrected check lists by thread and namespace before applying pagination.
This does not qualify every `alist` filter or limit, OWA's native
interrupt/recovery contract, real process failure or effect receipts,
concurrent/repeated scopes, branch routing, lineage verification or safe public
namespace projection. The direct nested profile above addresses the stated
finite cases; broader scope support, S4-02 and T50 remain open.

## Declared custom diagnostic source profile — 2026-11-02

The separate required `langgraph.streams.custom@1.0.0` profile uses the native
SDK custom writer for workflow-declared root-task diagnostics. It requires the
base stream profile and one to 64 immutable bindings. Each binding selects a
bounded literal JSON value or the completed task's output. Literal strings are
not evaluated as jq. Events are bounded, original-owner observations; they are
not published to the Open Workflow business event bus and do not prove a
checkpoint committed. A writer failure or oversized frame ends observation
without changing the workflow outcome. The [operator guide](native-streams.md)
documents the configuration and its limits.

Local SQLite/PostgreSQL checks cover native writer use, optional declarations,
admission limits, original-owner access, failure isolation, separate business
event delivery, resume, replay, process exit and malformed native events. The
complete stream/API, projection, buffer, registry, transport and custom-config
selection passed **189 cases with zero skips** against a fresh PostgreSQL
database; its JUnit report passed the hosted job's witness gates. Common
workflow/admission and CI selection checks passed 82 cases, the ADK adapter
rejected the required extension, and strict type checking passed on 194 source
files. An earlier PostgreSQL attempt on a database used by a prior candidate
returned `runtime_profile_changed`; a subsequent fresh-database selection
passed. Hosted qualification, remaining native stream modes, T50 and full
S4-02 remain open.
Frozen source `f0f29a5` was submitted on
`codex/s4-02-custom-stream-qualification-f0f29a5` in
[workflow run 41423898222](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41423898222).
Its native-stream job passed **189 cases with zero skips** in 90.88 seconds on
hosted Linux. Its separate branch job is running and the full workflow is not
yet complete; broader T50 and S4-02 qualification remain open.

## Timestamped debug source profile — 2026-11-02

The separate required `langgraph.streams.debug@1.0.0` declaration observes a
bounded projection of the pinned SDK's native debug stream. It requires the
base stream profile. Public events contain a timestamp and either a public
task reference with lifecycle status or a root-checkpoint occurrence. Native
step numbers, IDs, task inputs and outputs, exceptions, checkpoint contents and
nested checkpoint events are excluded. Malformed SDK events terminate
observation without taking over execution. No checkpoint reference is emitted
by this profile, and it does not grant state-read access.

Local SQLite/PostgreSQL checks cover required and optional declarations, owner
isolation, nested tasks, failures, interruptions, resume, native Send and replay
targets. Eight actual-process exit/restart cases across the base, task,
checkpoint and debug profiles and four malformed-debug projection cases pass;
the ADK adapter rejects the required capability. A parallel test attempt sharing
one PostgreSQL database produced `runtime_profile_changed` and a separate
state-unavailable response. A subsequent isolated selection using a fresh
database passed 10 cases; the latter response did not expose enough detail to
prove its cause. The isolated complete stream/API, projection, buffer,
registry and transport selection then passed **151 cases with zero skips** on
SQLite and PostgreSQL. Its JUnit report also passed the CI witness gates;
strict type checking passed on 194 source files. Hosted qualification and the
remaining stream modes, T50 and full S4-02 remain open.
Frozen source `2577879` was submitted on
`codex/s4-02-debug-stream-qualification-2577879` in
[workflow run 41420479657](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41420479657).
Its native-stream job passed **151 cases with zero skips** in 92.63 seconds on
hosted Linux. The overall workflow is still running, and later custom-stream
changes and full S4-02 remain separately gated.

## Root checkpoint source profile — 2026-11-02

The separately required `langgraph.streams.checkpoints@1.0.0` profile adds
opaque root-checkpoint references to the native stream. It is advertised only
when both the native stream and native state reader are installed, and it
requires both corresponding workflow declarations. SDK checkpoint IDs,
threads, nested scopes and native state are not projected. Observations are
not proof of a committed or retained checkpoint; state reads independently
enforce their existing ownership, authorization and evidence checks.

Local SQLite/PostgreSQL checks cover optional versus required declarations,
missing dependencies, reference matching against root history, nested-scope
filtering, original-owner isolation, malformed native identity, restart and
replay targets. A separate permission test confirms that a stream reference
does not grant `state.inspect`. Six process-exit cases cover the base, task and
checkpoint profiles across both stores, and the actual ADK adapter rejects the
required capability. The strict repository type check passes. This source
profile has not been hosted-qualified or published; other stream modes, T50 and
full S4-02 remain open.

The combined stream, projection, buffer, registry and transport selection
passed locally with **124 cases and zero skips** on SQLite and PostgreSQL; the
separately added no-`state.inspect` permission check passed on both stores.
Existing owner/state inspection regressions passed six cases. These runs do
not qualify a hosted image or the broader T50 criteria.
Frozen source `13aa837` was submitted on
`codex/s4-02-checkpoint-stream-qualification-13aa837` in
[workflow run 41418377253](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41418377253).
Its native-stream job passed **126 cases with zero skips** in 45.12 seconds on
hosted Linux. The overall workflow is still running; later debug/custom stream
changes and full S4-02 remain separately gated.

## Task lifecycle source profile — 2026-11-02

The separate required `langgraph.streams.tasks@1.0.0` declaration extends the
configured base stream with bounded native task lifecycle observations. It
requires `langgraph.streams@1.0.0`; optional or absent task declarations emit
no task events. Projection exposes only a public scope/task reference and a
started/completed/faulted/interrupted status. It does not expose SDK task IDs,
input, results, exceptions, triggers or interrupt payloads. Invalid native
shapes fail the observation closed without taking over workflow execution.
See the [operator guide](native-streams.md) for authorization and retention.

Local SQLite/PostgreSQL checks cover required versus optional declarations,
original-owner access, normal/faulted/interrupted and nested tasks, resumed
cursor continuity without repeating the model effect, and rejection without the
required base profile. The combined existing stream/projection/registry/transport
regression passed 94 cases on the two stores; a separate three-case resumed-task
and malformed-projection selection passed on both stores. Four actual-process
exit/restart cases passed across the two stores with and without the task profile:
old cursors become unavailable, native resume completes, and the prior model
effect is not repeated. Actual ADK rejects
the new required capability before native mutation. The repository-wide strict
type check passes after three existing lineage typing issues were corrected.
These are local development results; hosted qualification, other stream modes,
T50 and full S4-02 remain open.

A follow-on SQLite/PostgreSQL integration check replays a retained checkpoint
after an effect and verifies that the new invocation emits task statuses only
for its continued task. The source effect is not repeated, and the new target
remains independently observable by its owner.

Separate local SQLite/PostgreSQL coverage combines the task profile with a
non-competing native Send fan-out. Both branches emit their own started and
completed public task events, and observation remains available through the
join. This follow-on case is newer than the frozen hosted source below.

The dedicated PostgreSQL CI job now selects the complete stream/API,
projection, buffer, registry and transport suite on both stores, requires at
least 90 cases, zero skips and the named task-profile lifecycle witnesses, and
retains its JUnit report. Its exact selection passed locally with **100 cases,
zero skips**. Hosted results are recorded separately when the frozen run ends.
The frozen source `568f52d` is being qualified on
`codex/s4-02-stream-qualification-568f52d` in
[workflow run 41416534381](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/41416534381);
the dedicated Linux stream job passed **100 cases with zero skips** in 57.94
seconds. The overall workflow is still running; this does not qualify newer
checkpoint, debug or custom profiles or complete S4-02.
Its separate native state-branch job hit the earlier 35-minute timeout at 96%
(exit 124); its unfinished cases are not counted as passes. Source `f0f29a5`
contains the subsequently increased bounded allowance and is queued separately.

Status: the private foundation is merged through PR #84 (`73778d6`). The opt-in
public values/updates profile is qualified at `a597134` below. This record owns the stream work;
[memory qualification](s4-02-native-memory-acceptance.md) and [channels/Send](s4-02-native-channels-acceptance.md)
retain their separate evidence. S4-02 and T50 remain open.

## Contract and ownership boundary

Consumers are applications observing their original authenticated invocation.
The adapter produces observations; a future common HTTP endpoint must select a
log only after the existing original-owner check and a separate stream-read
authorization action. A correlation user/session label or a replay cursor never
grants access. Core owns bounded transport; only the adapter understands native
SDK values and updates. Engine checkpoints and execution journals stay separate.

The private first profile projects only current task data and public OWS scope
and task references from the pinned SDK's `values` and `updates` modes. It never
serializes the native snapshot envelope, graph/node/thread/checkpoint IDs,
receipts, routing counters, variables, context or internal plan. Data values
can still be sensitive: this is a data-bearing observation boundary requiring
original ownership and explicit authorization, not the existing sanitized
lifecycle diagnostic stream. Messages, debug, checkpoints, tasks, custom modes
and JavaScript tool streams remain unsupported.

Observations are asynchronous, process-local and best effort. They reflect SDK
emission order and do not prove a checkpoint commit or a business effect. One
native `astream` drives execution with synchronous durability; it replaces the
single private `ainvoke` only when an internal observer is supplied. No second
graph invocation manufactures observations. Ordinary execution keeps its
existing driver. A missing/closed/slow observer cannot cancel or stall business
execution; an unprojectable or oversized event ends observation explicitly.

Private JSON envelopes use `owa/native-observation/v1`, an invocation ID, mode,
public scope/task reference and projected data. Immutable encoded bytes detach
them from later runtime mutations. Defaults retain at most 256 events/1 MiB,
at most 64 KiB per frame, 32 consumers and 64 queued events per consumer. Limits
are validated before constructing a log. Eviction respects both count and bytes;
slow consumers terminate explicitly without blocking producers or other readers.

Opaque cursors contain a random per-log incarnation and ordinal. Only a cursor
whose entire following interval is retained may replay. An expired, malformed,
future, other-invocation or prior-process cursor fails explicitly. Registering a
live subscriber and taking its backlog are one event-loop operation. This is
observation replay, not workflow replay, durable retention or a resume command.

## Private foundation verification

Runtime source is frozen at `baebb73487e3b3c5dfc7f6ed46f83ddbc40b1898`.
Before freezing, all seven actual SDK projection cases passed against SQLite
and PostgreSQL: both observation modes preserve one model dispatch and final
workflow output, closed/oversized observation cannot fault execution, private
native fields are absent, and another invocation's observer is rejected before
execution. The final core transport suite passes 29 cases, including cancelled
reads and explicit projection failure. Four tracking guards, strict mypy over
159 source files, Ruff, formatting and Markdown links pass.

The frozen Windows and Docker/Linux selections each pass **106 cases with zero
skips**, in 215.26 and 70.64 seconds respectively. They include 29 new core
transport cases, seven actual SDK projection cases, 36 existing native
task/adapter/resume cases, eight shared fencing cases and 26 authority cases.
The 34 opposite-engine cases are deliberately deselected. Separate fresh
PostgreSQL databases keep the platform runs independent. Linux reuses the immutable dependency image
`sha256:591b1bc4959940d8c6d7fa4f5c5b2471ddf2d68570e04415cbc420981f5e9f42`
only after checking matching root/engine locks, with read-only root/source,
non-root execution, dropped capabilities and bounded resources. Evidence is
retained under `tmp/merge-20261025/baebb73/`. All **1,226 frozen source inputs**
remain unchanged. This qualifies the private component only; no public native
streaming, full T50, full-repository or release claim follows from these checks.

## Public original-owner observation candidate — 2026-10-26

The candidate adds the [configured source profile](native-streams.md), [bootstrap example](../examples/native-stream.yaml)
and [OWS workflow](../examples/native-stream-workflow.yaml). Selecting
`observability.native_streams` requires authenticated API ingress and original
execution authorization. Exact required `langgraph.streams@1.0.0` declarations
enable collection on the native adapter. Optional/absent declarations collect
no task data. Unsupported required profiles reject before `/v1/invoke` creates
an invocation. Default serialization and admission remain unchanged.

The HTTP endpoint verifies original ownership, current `invocations.stream`
permission and retained original authority before looking up observations.
It never owns execution, writes common recovery evidence or dispatches tasks.
Mode, frame, history, queue, response and aggregate registry budgets are bounded.
Global response slots survive log eviction until the actual response closes;
sender deadlines, cancellation and disconnect cleanup release them. Partial
projection/retention never silently advances a requested cursor. Waiting
segments finish their responses; a same-worker resume can extend the retained
incarnation. The actual abrupt-exit witnesses require unavailable old cursors,
recoverable native checkpoints and no repeated model call after resume.

The restart witness exposed a real Windows fenced-write issue. A selector main
loop passes admission, but the independent write thread previously used the
process-wide default Proactor policy, which psycopg rejects. The common write
helper now explicitly creates a selector loop using `asyncio.Runner` without
changing the process-wide policy. The worker retains a selector main loop and
the default global Windows policy, so both ordinary and thread-created loops
are covered. Cancellation still drains the native transaction before release.

Focused API/projection development checks pass on SQLite/PostgreSQL, including
original-principal isolation, explicit permission, changed-policy denial,
bounded replay/filtering, waiting/resume, network cancellation, subscriber
pressure, abrupt process exit and configuration-only startup. Strict typing,
Ruff and the earlier core buffer/registry/transport checks pass. Final frozen
native, common ownership/recovery and ADK compatibility checks pass at the
replacement source below.

Failed attempts are retained under `tmp/merge-20261025/stream-api-*.xml`:
the test policy initially omitted `model.complete`; a four-event retention
test correctly reported a resume replay gap before a separate retained-interval
case selected a sufficient budget; the fresh worker exposed the Proactor error;
and the example initially used an unsupported prefix resource pattern. Those
fixtures/example are corrected without weakening authorization or replay rules.

### Frozen public qualification — `e766fab`

Runtime and tests are frozen at
`e766fab59f71b32a472a5ac44d00054163188b2e`. The combined stream, ownership,
journal, native checkpoint and write-recovery selections ran on
Windows and read-only Docker/Linux with separate fresh ordinary PostgreSQL and
pgvector databases. Linux reuses the private profile's locked dependency image;
the vector service remains an optional test component. No package is installed
at container startup. Manifests, logs and XML are retained under
`tmp/merge-20261025/e766fab/`.

| Selection | Windows | Frozen Docker/Linux |
| --- | --- | --- |
| Combined stream/ownership/native-write/checkpoint regression | Intentionally stopped after the confirmed Linux failure; partial log retained | 317 passed, one startup-order failure, zero skips |
| Separate actual ADK authority/fencing/native-stream rejection | 18 passed, zero skips | 18 passed, zero skips |
| SDK-free core/API/configuration/recovery/tracking | 242 passed; 46 PostgreSQL cells initially skipped | Not selected |

The first Windows ADK helper selected a nonexistent `sqlite` extra and ran no
tests; its terminal output is retained as `adk-contract-windows-attempt1.log`.
The corrected helper selects ADK's own `native`/`postgres` extras and a fresh
database. It does not install LangGraph dependencies into the ADK environment.

The combined Linux run revealed that the new stream configuration check preceded
the established unsupported-Windows-loop preflight. Its minimal startup probe
therefore failed with missing configuration instead of the intended early
`unsupported_event_loop` error. Windows' slower duplicate selection was stopped
only after this specific failure was verified; it is not counted as success.
The guard order is restored, preserving rejection before service setup. All
seven actual adapter/startup cases pass the focused correction check. Final
qualification must use the replacement frozen commit and new databases.

### Replacement public qualification — `a597134`

The guard-only replacement runtime is frozen at
`a59713444e70bffd07d7681a4dc3feb8d2e6d8f2`. Its **318-case combined selection
passes on both platforms with zero skips**: 564.50 seconds on Windows and 218.96
seconds on frozen Linux. All **1,237 Linux source inputs remain unchanged**.
The separate 18-case actual ADK selection passes on both platforms with zero
skips. All use fresh databases.
The initial `e766fab` evidence above remains retained. Common runtime, ADK,
tests and example inputs are byte-identical between the two commits; the
SDK-free 242-pass/46-optional-skip result is retained for those unchanged inputs.
New source manifests and reports are under `tmp/merge-20261025/a597134/`.
The 46 omitted SDK-free PostgreSQL cells were selected directly from the original
XML and rerun against a fresh PostgreSQL database at `a597134`: **46 passed,
zero skips**, in 22.46 seconds. The baseline and supplemental selections cover
288 distinct core/API/configuration/recovery/tracking cells; they are separate
runs, not a single full-repository qualification.

| Replacement selection | Windows | Frozen Docker/Linux |
| --- | --- | --- |
| Stream/API, ownership/journal, native checkpoint and memory write/recovery | 318 passed, zero skips | 318 passed, zero skips |
| Actual ADK authority/fencing/required-stream rejection | 18 passed, zero skips | 18 passed, zero skips |
| Supplemental common PostgreSQL cells omitted from baseline | 46 passed, zero skips | Not selected |

## Remaining implementation and verification

The qualified private source above advertises no public stream capability.
The qualified public source opts in only to the named values/updates profile.

Continue other stream modes and the remaining full T50 criteria with
explicit access/redaction contracts. The portable lifecycle and A2A streams
retain their separate behavior; source qualification does not publish an image.

Native state updates, workflow replay and time travel retain their independent
ownership, fingerprint, receipt and checkpoint gates. This foundation neither
opens them nor completes any research inventory row.
