# S4-03 experimental JavaScript literal execution

The frozen `5310f5a` CI run passes the JavaScript package job and the required
13-case comparison across actual ADK, LangGraph Python and Node. This verifies
the literal component's named outcome projection only. Full engine identity,
durability, expressions, calls and the broader S4-03 scope remain open.

Current integration: see the [main checkpoint](validation-history/main-integration-2026-10-25.md)
for current results, the final hosted-fixture repair and remaining gates.
The full task stays open. Earlier counts and pending statements below are
retained development history, not additional current acceptance claims.

Status: authored and locally tested; S4-03 remains open. This is an execution
component in the isolated private Node package, not a production engine adapter
or a public invocation API. The official OWS 1.0.3 schema and its pin are unchanged.

`executeLiteralWorkflow` loads a complete canonical definition, admits every
task, freezes a typed private program and builds actual LangGraph nodes. Its
finite scope is literal `set`, nested `do`, and standard `continue`, scope-local
named jumps, local `exit` and whole-workflow `end`. All operations remain in
native graphs. The component performs no executable, catalog, provider or
protocol operation and creates no competing sandbox path. Missing workflow
source generates the canonical one-task call to `agent:1.0.0@default`; admission
rejects it because catalog calls are not implemented by this profile.

Admission rejects expressions, transforms, schemas, other task types and native
extension declarations before graph construction. Invalid/duplicate names and
foreign transition targets reject. Runtime JSON is limited to 1 MiB, depth 64
and safe JavaScript integers; host objects, accessors, sparse arrays, non-finite
values and symbol properties reject. Task names are bounded to 256 UTF-8 bytes,
diagnostic references to 8 KiB, total tasks to 256, nested scope depth to eight,
and shared execution steps to 512. SDK exceptions use a fixed sanitized common
error; no native graph/program object is returned. The result contains only
status and output. No plan wire format is introduced.

`literalExecutionCapabilities()` explicitly reports experimental status and
the absence of public invocation identity, persistence, recovery, expressions,
calls and native extensions. Python's public invocation/fingerprint contract is
not implemented by this component. General JS workflow compilation/execution,
durability, common services, jq semantics, identity and outcome parity remain
required before it can become an engine adapter. Shared fixture overlap does not
promote any full proposed criterion or schema-constraint row.

Nine exact fixtures are consumed by Node and the Python adapter contract suite:
literal object/string data, sequence, named jump, continue, nested sequence,
nested exit, nested end and prototype-shaped task/data names. Windows Node
24.16.0 with the pinned npm 12.0.2 and LangGraph JS 1.4.21 passes 43 package tests,
including whole-definition rejection before native graph construction, bounded
loops/values/tasks/depth and non-execution of host accessors. The production npm
dependency audit reports zero vulnerabilities. Actual independent ADK and
LangGraph Windows SDKs each pass all nine shared cases (eight-case selection
plus the final prototype case); root fallback checks remain separate evidence.

The optional `Dockerfile.tests` installs pinned dependencies and compiles at
build time. CI runs it as an arbitrary UID with read-only root, no network and
finite memory/CPU/PID controls. It is not a production image or release target.
The frozen `b9b72ee20d7184a91fe7f92860f14048707df80c` test image passes all
43 cases on Linux under those controls, with no skips. Its source input manifest
contains 1,151 files. Coherent hosted qualification of this component remains
pending. Local reports are retained under `tmp/javascript-sandbox-20261025/`.

## Literal structured faults candidate — 2026-10-25

The next candidate admits literal inline `raise.error` objects. Actual native
nodes throw the common `workflow_execution_error` with the Python contract's
detail/title/type message precedence and canonical JSON Pointer `instance`.
Nested scopes propagate the same public error. The immutable private program
and error projections contain no SDK object; a caller can mutate its returned
projection without changing the original admitted error. Definition-wide
admission still precedes native construction, including unreachable later tasks.
Expressions remain unsupported. Errors can now also be [named](#named-definitions).

Four exact fault fixtures now join the nine success fixtures. Windows Node
passes all 48 package tests; each independent actual Python SDK passes all
13 shared cases. The initial two Node failures exposed invalid fixture
assumptions: a URI was used where the schema describes a JSON Pointer, and a
named error reference was placed outside its required `raise.error` envelope.
The fixtures now use their valid official forms; the schema and validators are
unchanged. Python's annotation-only default accepts the former URI format,
while the pinned JS validator rejects it. This known format-validation
difference was an S4-04 parity gap until 2026-12-26, when core began to
[check this format](validation-history/s4-04-schema-javascript-constraints.md#difference-found-expressions-beside-a-format).
Current-source Docker and coherent hosted qualification remain required.

## Literal `try`/`catch` (local development result)

The Node component now executes `try` with a literal `catch`. The profile was
derived from actual ADK and LangGraph Python behavior on the same inputs, which
agreed on every probe, and 16 new shared fixtures (13 success, 3 fault; 29 in
total with the earlier 13) are consumed byte-for-byte by Node and both Python
engines.

Supported: `catch.errors.with` filters over `type`, `status`, `instance`, `title`
and `detail` (all must match by equality; `title` falls back to the error code and
`detail` to the message, as in Python), a required `catch.do`, `catch.then`
(`continue`, `exit`, `end` or a scope-local name), nested `try` and a handler
fault propagating with its own instance. Unmatched errors propagate unchanged.

Rejected before any native graph is constructed: an empty `catch` or `catch.do`, unknown filter keys or wrongly typed filter values, and
expressions. The official schema separately rejects a `try` without `catch` and
malformed `as`/`with` values. The step-limit bound is deliberately not catchable.
A `catch` without `do`, and `catch.then` on a task that has its own `then`, were added later;
see [below](#catch-without-tasks). `catch.when`, `catch.exceptWhen`, the caught error and `catch.retry` were added later; see
[runtime variables](#runtime-variables-and-catch-conditions) and [retries](#retries). For `timeout`, see [timeouts](#timeouts); for `use`, see
[named definitions](#named-definitions) and [functions](#functions).

Local evidence: Node 66/66 passes; the shared-fixture contract selection passes on
ADK and LangGraph with the literal-parity checks (297 passed in the combined CI
selection). This is not hosted qualification, does not promote any proposed
criterion or schema-constraint row, and S4-03 remains open.

<a id="catch-without-tasks"></a>

### `catch` without `do`, and two transitions

A `catch` does not need `do`, for example when it only retries. As in core, the workflow then
continues with the data and context of the last task that completed directly in `try`. If the error
is handled and `catch` has its own `then`, that one is followed, and otherwise the task's `then`.
37 shared cases match on Node, ADK and LangGraph Python.

These cases showed that the LangGraph Python engine failed such a workflow with "native scope is
absent from the derived plan", while ADK completed it. It now completes there too.

An empty `catch: {}` stays rejected here. Every field of `catch` is optional in the language, so it
should handle every error, as `catch: {as: error}` does. Core lets the error through instead.

## Literal non-competing `fork` (local development result)

`fork` with literal branches executes in Node. Behavior was probed on actual ADK
and LangGraph Python, which agreed on every case, and nine more shared fixtures
(eight success, one fault; 38 in total) are consumed identically by Node and both
Python engines.

Supported: `fork.branches` where each branch is one named task (`set`, `do`,
`raise`, `try` or a nested `fork`), optionally with `compete`. For `compete: true`, see [competing branches](#competing-branches).
The output is the array of branch outputs in branch order; a `do` branch yields its
last output. Each branch receives the fork task's input, runs as its own native
graph, and a branch fault keeps the branch task's own instance
(for example `/do/0/par/fork/branches/1/b`) and is catchable by an enclosing `try`.
The shared step and task bounds apply across all branches.

Rejected before any native graph is constructed: any other `fork` field, non-literal values and unsupported task types.

The first branch to fail ends the fork, as in both Python engines. The other branches
take no further step, and the `signal` of a model or tool call that they are running is
aborted. The fork fails with the first error once those calls have ended; it gives up on
a call that ignores its signal at that call's own time limit. A `catch` inside another
branch does not see the stop. When two branches fail at almost the same moment, which one
is first can differ between engines. Node, ADK and LangGraph Python run the 55 cases in
`tests/fixtures/javascript-fork-failure.json`, which count the calls that were made and
stopped. In 40 of them the branches compete. Earlier versions of this component let every branch finish and reported the
first failure in branch order.

`then: end` in a branch, at any depth, [ends the workflow](#ending-the-workflow-from-a-fork).

Local evidence: Node 76/76 passes; the shared-fixture contract and CI selection
passes on ADK and LangGraph (315 passed). This is not hosted qualification and
promotes no proposed-test or schema-constraint row; S4-03 remains open.

### Competing branches

With `compete: true` the first branch with an outcome decides the fork, as in core:

- If it completes, its output is the output of the fork. Its exported context is discarded.
- If it fails, the fork fails with its error, which an enclosing `try` can catch. The language
  does not say what a failure does in a race; this is what core does.
- If it ends the workflow, the workflow ends with its data and context.

The other branches are stopped like those beside a failed branch, and nothing they return counts.
The fork waits until their calls have ended. If a call of the first branch has an unknown outcome,
the whole workflow fails.

If several branches are ready at almost the same moment, any of them can win, and engines can
differ. Core also stores the winner, so that a resumed workflow keeps it. This component has nothing
to resume.

40 shared cases compare the outcome and the calls on Node, ADK and LangGraph Python, and four more
compare the native events with LangGraph Python. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`.

## jq expressions in `set` values (local development result)

The Node component evaluates `${ }` runtime expressions in `set` values with jq 1.8.2
(`jq-wasm` 3.0.0-jq-1.8.2, pinned exactly; the owner approved this dependency on
2026-11-01). The port in `engines/langgraph-js/src/expressions.ts` mirrors core's
evaluator: identical prelude and postlude text (so `$__loc__` line numbers match),
`env`, `input`, `debug`, `halt`, `now` and `$ENV` disabled, modules rejected,
exactly one JSON result, finite output, safe integers and bounded depth, value-only
evaluation (keys stay literal), whole-value expressions keeping their JSON type and
mixed text interpolating compact JSON.

Behavior was probed on actual ADK and LangGraph Python, which agreed on every case,
and 26 more shared fixtures (15 success, 11 fault; 64 in total) are consumed
identically by Node and both Python engines. Expression failures use the common
`expression_error` code with `{instance}` details at run time. They are catchable
like Python's: a `catch` filter sees `type` `.../errors/expression`, `status` 400 and
`title` `expression_error`. Admission errors (invalid jq, undefined variables,
unterminated expressions, `$ENV`, modules) are raised before any graph is built with
`{reference}` details; Python raises the same messages from `compile_workflow`, which
the shared fault harness cannot express, so they are covered by Node tests that
quote core's values.

Not supported and rejected as outside the profile: expressions in `raise`, `catch`
filters and transitions, which stay literal. The variables that core binds from
workflow state were added later; see
[runtime variables](#runtime-variables-and-catch-conditions).

Known limits:

- jq has no time limit here, so an endless expression such as `def f: f; f` blocks the
  Node event loop.
- Each run has its own jq instance, with at most 256 MiB of memory. An expression that
  needs more ends its run with an `expression_error` whose `reason` is
  `evaluator_crashed`. `catch` does not handle it, and other runs are not affected.
- One expression may be at most 512 KiB long. jq keeps the program text on a 1 MiB
  stack and does not check for an overflow, so a longer text can hang the process.
  Variables are passed as data and do not count.
- Results are limited to the shared 1 MiB value bound.
- JavaScript always lists keys that look like array indexes, such as `"10"`, before an
  object's other keys. Python sorts them as text. Only expressions that show key order
  are affected.
- JavaScript has one number type, so a number written as `1.0` or `1e2` appears as `1` or
  `100` in text. Python keeps `1.0` and `100.0`.

`engines/langgraph-js/test/jq-limits.test.ts` covers the memory and length limits. In
earlier versions of this component all runs in a process shared one jq instance, and
variables were part of the program text. A variable of about 1 MiB could crash jq, and
expressions then failed in every later run. The Node check of the bundled jq version
guards dependency drift.

### Key order

Expressions such as `to_entries`, `keys_unsorted` and `tojson` show the order of an
object's keys. Core sorts the keys of the workflow, its input and model results, and
Node does the same. An object that an expression builds keeps its own order within the
task. After the task, LangGraph Python sorts the keys again, but ADK and Node keep them.
A portable workflow should therefore not depend on the key order of an earlier task's
result.

The jq functions `input_filename`, `get_search_list` and `input_line_number` describe
jq's command line, which does not exist here. As in core, they return `null`, an empty
list and an error.

Eight shared cases cover both points on Node, ADK and LangGraph Python.

### Strict and loose mode

`evaluate.mode` is `strict` by default: only `${ }` is an expression. In `loose` mode, as in core,
every text in a place for expressions is jq, and it stays text if jq refuses it or it fails. `${ }`
still works.

Loose mode can surprise. `length` becomes a number, and so does the date `2026-01-02`, because
jq subtracts. A condition that is not valid jq is a text, and a text counts as true. Data is never
taken as an expression, only what the workflow says.

- The mode belongs to one workflow. A child workflow has its own.
- A value that is not allowed, such as a number that is too large, is an error in both modes.
- A `raise` task is rejected in loose mode, because errors are literal in this component.
- Every text in a place for expressions may be at most 512 KiB long.
- `evaluate.language` can only be `jq`.

120 shared cases on Node, ADK and LangGraph Python cover the modes. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`.

### Evidence

Local evidence: Node 105/105 passes; the shared-fixture contract and CI selection
passes on ADK and LangGraph (367 passed); `npm audit --omit=dev` reports no
vulnerabilities. This is not hosted qualification and promotes no proposed-test or
schema-constraint row; S4-03 remains open.

## `switch` (local development result)

`switch` executes in Node with jq `when` conditions. Behavior was probed on actual ADK
and LangGraph Python, which agreed on every case, and 23 more shared fixtures (19
success, 4 fault; 87 in total) are consumed identically by Node and both Python engines.

Semantics, as observed: `when` cases are evaluated in listed order and the first with a
jq-truthy result (anything except `null` and `false`, so `0` and a literal string such
as `"false"` are true) is selected; later `when` expressions are never evaluated. The
default case (no `when`) is taken only if no `when` case matches, wherever it is listed.
The data is unchanged. The selected case's `then` applies: a named task, `exit`, `end`,
or `continue` meaning the natural next task. The task-level `then` applies only when no
case is selected, and an explicit `continue` on a case or default does not use it. A
`when` failure is an `expression_error` at the switch task and is catchable.

Admission errors are raised before any graph is built with the same codes, messages
and details as core: a duplicate case name, an unknown target (with `target` detail),
more than one default, and invalid or denied `when` expressions (reference
`.../switch/N/case/when`). Rejected as outside the profile: workflow-state variables in
`when`, as for `set`. Backward jumps work and are bounded by the shared step budget.

Local evidence: Node 129/129 passes; the shared-fixture contract and CI selection passes
on ADK and LangGraph. This is not hosted qualification and promotes no proposed-test or
schema-constraint row; S4-03 remains open (`for`, calls, durability and public identity
are still unimplemented).

## `for` loops (local development result)

`for` executes in Node with jq `in` and `while` expressions and per-iteration variable
bindings. Behavior was probed on actual ADK and LangGraph Python, which agreed on every
case, and 24 more shared fixtures (16 success, 8 fault; 111 in total) are consumed
identically by Node and both Python engines.

Semantics, as observed: `in` must evaluate to an array (an object, number, null or
string, including literal text such as `"[1,2]"`, is a `workflow_semantic_error`
"for.in must evaluate to an array" at the loop task). The data threads through the
iterations and the result is the last iteration's data; an empty array leaves the data
unchanged. The item and index variables default to `$item` and `$index`, can be renamed
with `each` and `at`, exist only inside `while` and the body, shadow outer loops of the
same name, and are not visible to `in` or after the loop. `then: exit` in the body ends
only that iteration, a named jump is local to the body and restarts each iteration, and
`then: end` ends the whole workflow. Body failures keep the body task's instance and
are catchable.

`while` is a guard evaluated before each iteration with the loop variables bound. Its
`.` is the data the loop task received and does not change between iterations, so a
condition such as `.n < 2` over data the body updates never stops the loop. This is
observed core behavior, probably not the specification's intent; Node reproduces it so
the engines agree, and it is recorded as a fixture
(`for-while-sees-the-data-the-loop-received`) so neither side can drift silently.

Admission errors carry core's codes, messages and references: invalid or reserved
binding names (`ENV`, non-identifiers) at `.../for/each` or `.../for/at`, equal item and
index names at the loop task, and invalid `in`, `while` and body expressions at
`.../for/in`, `.../while` and `.../set`. Not probed, so not claimed: the catch-filter
values (`type`, `status`) that the "for.in must evaluate to an array" error presents,
and loops combined with `fork` or `try` beyond the fixtures.

Local evidence: Node 155/155 passes; the shared-fixture contract and CI selection passes
on ADK and LangGraph. This is not hosted qualification and promotes no proposed-test or
schema-constraint row; S4-03 remains open (calls, durability and public identity are
still unimplemented).

## Task data flow

Every supported task type accepts `if`, `input.from`, `output.as` and `export.as`.
Behavior was probed on actual ADK and LangGraph Python, which agreed on every case,
and 61 more shared fixtures (53 success, 8 fault; 172 in total) are consumed
identically by Node and both Python engines.

Semantics, as observed:

- `if` uses jq truthiness on the incoming data, so `0` and literal text are true. A
  skipped task keeps its data and context, applies none of its transforms and still
  follows its own `then`.
- `input.from` sets the task's data and `$input`. `output.as` transforms the result,
  and `export.as` then reads that output and replaces `$context`. The context starts
  as the workflow input.
- Exported context carries through nested `do`, `try`, `catch` and loop iterations.
  Contexts exported inside `fork` branches are discarded.
- A `catch` handler continues from the data and context of the last task that
  completed directly in `try`. This corrects the component's earlier behavior, which
  restarted the handler from the data `try` received. A failure in a `try` task's own
  `output.as` or `export.as` is not caught by that task.
- Nested `then: exit` and `then: end` still apply the enclosing tasks' transforms.
- Workflow-level `input.from` selects the first data, `$context` and `$input`.
  Workflow-level `output.as` runs after the last task, also after `then: end`, and sees
  the final `$context`. A failure in either has no `instance`, because no task owns it.

Each slot sees only core's variables: `if` and `input.from` have `$context` and loop
bindings, `output.as` adds `$input`, and `export.as` adds `$output`.
[Other variables](#runtime-variables-and-catch-conditions) are listed below. Anything
else is an `expression_error` at that slot. Loop and `catch.as` names that core reserves are now
rejected with core's error.

`then: end` inside a `fork` branch was rejected at first and is now
[supported](#ending-the-workflow-from-a-fork).

### Generated-workflow comparison

Node was also compared with the Python engines on 2168 generated workflows (668 on ADK,
1500 on LangGraph) that combine the task-level features. 2147 matched exactly. The
other 21, and separate string-data probes, exposed three defects. All are now fixed and
covered by fixtures:

- **Both Python engines** ignored a task's own `then` when its last nested task used
  `then: continue` or `then: exit`. A `do` task marked `then: end` therefore let the
  next task run (7 cases). The fix is in core.
- Node gave the "for.in must evaluate to an array" error no `type` or `status`, so
  `catch` filters missed it (1 case).
- Node parsed string task data as JSON text, so plain text failed and `"5"` became a
  number (found by the probes).

Thirteen cases still differ, for known reasons:

- Nine differ in object key order, inside text built with `tostring`. See
  [key order](#key-order).
- Three report a different branch when several `fork` branches fault.
- One reports a different message when two values in the same object both fail.

Local evidence: Node 217/217 passes; the shared-fixture contract passes on ADK and
LangGraph. At `5f7b971` the hosted
[Node suite and 172-case comparison](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673614007)
also pass. The generated-workflow comparison is local only. No proposed-test or
schema-constraint row is promoted; S4-03 remains open.

## Data schemas

`input`, `output` and `export` on tasks, and `input` and `output` on the workflow,
accept `schema.document` with an inline JSON Schema 2020-12 document (`format` absent,
`json` or `json:2020-12`). A further 26 shared fixtures (16 success, 10 fault; 198 in
total) are consumed identically by Node, ADK and LangGraph.

- `input` checks the data before `from`; `output` and `export` check the result of `as`.
  An `export` schema without `as` checks the current context. A skipped task checks
  nothing.
- A violation is a catchable `workflow_semantic_error` with `type`, `status` 400, `path`
  and `validator`. A workflow-level violation has no `instance`.
- Only the first violation is reported: the first by data path compared as text, then by
  keyword name. `format` is an annotation and is not enforced, as in core.
- A child schema that is literally `false` reports its parent's path and the validator
  `None`. This is observed core behavior, and Node reproduces it.

The component has its own small validator, because the bundled one enforces `format` and
does not report the same violation. It was compared with core on 120000 generated
schema and value pairs with no difference; 206 of them are committed in
`tests/fixtures/javascript-data-schema.json` and checked against both core and Node.

Later additions, with 254 more shared cases that also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`: `pattern`, `patternProperties`,
`propertyNames`, `unevaluatedItems`, `unevaluatedProperties`, `contentSchema` (an annotation) and
`$anchor`.

- Patterns are read as core reads them, with Python's syntax and meaning. `$` also matches before a
  final line break, for example, and `\d`, `\w` and `\s` cover all of Unicode. A pattern that is
  invalid for Python is refused before the run.
- Rejected before execution, although core accepts them: look-around, back-references, octal
  escapes, flags, named groups, possessive repetition, `\B`, `\N`, groups nested more than 50
  deep and patterns that need more than 5000 steps when their repetitions are written out.
- The time of a match grows with the length of the pattern times that of the text, for every pattern.
  The patterns of one validation share 10 million steps; more is the evaluation limit below.
- `propertyNames` holds one keyword, of `anyOf`, `const`, `enum`, `maxLength`, `minLength`,
  `not`, `oneOf` and `pattern`, or is a boolean. With more, the reported violation would depend on
  the order of the data.
- Characters that were added to Unicode after the version of the Python in use can differ in `\d`
  and `\w`. All others were compared one by one.
- A local comparison with Python found no difference for 300000 generated patterns, of which
  130000 were matched with eight texts each, and for 28000 pairs of a schema and a value.
- An `$anchor` that two subschemas share is rejected. Core uses one of them.

<a id="schema-documents"></a>

`schema.resource`, and references to other documents, work for the documents that the host passes in
`options.schemas`: a map from the exact `https` address to the JSON or YAML text. As in core's
[captured resources](schema-resources.md), the deployment decides which documents exist, and a
workflow cannot approve one.

- Nothing is fetched. A workflow that needs a document that is not in the map is rejected before the
  run. Core retrieves the documents itself and compares them with a digest; here the host does that.
- A host can pass up to 32 documents of at most 1 MiB each, 16 MB in all. Each is parsed under the
  rules for workflows, and must be an object or a boolean. Child workflows can use them too.
- A whole document must be valid if a workflow uses any part of it. A missing target, a target that is not a
  schema, and two documents with the same address or `$id` in one workflow are refused with core's message and position.
- References start from the nearest `$id`, also in a subschema. An `$id` may be relative if it has an
  absolute address to start from. Core follows the same rule in every keyword, and refuses a document
  with a malformed `$id` as `invalid data schema`.
- Rejected, although core may accept them: a relative `$id` without a base, a reference to the `$id` of
  another document, and an inline schema with an `$id` that a document or another part of it has.

113 shared cases cover this, and 32 more cover inline schemas with an `$id`. A local comparison of 12200 more
generated sets of documents, many with an `$id` in a subschema, found 2869 pairs with the same result, none with another
one, and no schema that runs here although core refuses it. The shared cases also pass in hosted CI: at `8e38fd7`
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51940452337) passes all 27 jobs.

Rejected before execution: other dialects, unknown keywords, `$dynamicRef` and `$dynamicAnchor`,
and references that never finish because they revisit the same value. Core accepts most of these. One validation is limited to
100000 evaluations; exceeding that is a `workflow_execution_error` that `catch` does not
handle.

Local evidence: Node 246/246 passes; the shared-fixture contract passes on ADK and
LangGraph. At `601381b` [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51683258355) passes all 23 jobs, including the
Node suite in its isolated image and the 198-case comparison. The 120000-pair
comparison is local only. No proposed-test or schema-constraint row is promoted; S4-03 remains open.

## Language-model calls

`call: llm:1.0.0@default` sends the evaluated `with` value to a model, or the task input
when `with` is absent. The answer is the task's result. The host passes the model as
`options.model`; this package has no provider client and reads no credentials. Without a
model, a workflow that contains the call is rejected before it starts.

The 39 `llm` and 72 agent cases in `tests/fixtures/javascript-model-call.json` run
identically on Node, ADK and LangGraph, all with scripted models and tools. Each case
checks the prompts the model received and the tool calls made, as well as the result. Core
runs them with `model.bounds` configured, because this component always applies those
limits. They are separate from the 198 literal cases, whose capture still rejects every
call, so the hosted exact-source comparison does not cover them.

- A `ModelCallError` is a catchable `model_error` (type `communication`, status 500).
- A timeout, any other model exception, or an unusable answer is a
  `workflow_execution_error` with `reason` `timeout`, `transport_failure` or
  `invalid_response`. `catch` does not handle it, because the model may already have acted.
- A prompt or an answer is at most 1 MiB, 32 levels deep and 65536 values and keys, with
  integers in JavaScript's safe range. A prompt outside these limits is a catchable
  `model_error` with `reason` `data_limit` or `invalid_data`, and the model is not asked.
  An answer outside them, or with a malformed tool request, is unusable.
- A well-formed tool request in the answer is returned as data.
- The time limit is 30 seconds by default and at most 120 seconds. The model's `signal`
  aborts at that limit, or when another branch of the same fork fails. Prompts and
  answers are copied.
- Known difference: a rejected call uses this package's own message; its code and
  reference are the same as core's.

Not included: real providers and
protocol calls. The text of an answer can be [observed](#native-events). Only a [stored run](#stored-runs) keeps a record of its
calls: any other workflow that starts again calls the model and any tools again.

At `157f2b2` [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51693552479)
passes all 23 jobs: Node 287/287, directly and in its isolated image, and the 35 cases
that existed then in the ADK, LangGraph and root suites.

## Agent call and tools

`call: agent:1.0.0@default` runs with the same host model, limits and failure rules, so the
generated default workflow runs too.

- The prompt is the evaluated `with` object, or the task input. A value that is not an
  object is wrapped as `{"input": value}`.
- The host's instruction and tool list replace any `instruction` or `tools` the workflow
  supplies. The instruction is `options.agentInstruction`, at most 64 KiB, with core's
  default text.
- The host passes tools as `options.agentTools`: at most 64, each with a unique name and an
  `invoke` function. That list is the only approval. It is fixed when the run starts, and a
  request for any other name is a catchable `tool_error`. The prompt lists tool names only,
  as in core, so the host's model must know what each tool expects.
- An answer can request up to 16 tools. Every request is checked before any tool runs, so
  one malformed request stops them all. Tools then run one at a time in order, and the
  model is asked again with their results. After 8 rounds the call fails with a catchable
  `tool_error`.
- The model writes the arguments, which are at most 64 KiB. This component checks their
  form, not their meaning, so each tool must validate what it receives.
- A `ToolCallError` is a catchable `tool_error`. A tool that throws anything else, or
  passes `options.toolTimeoutMs` (same default and maximum as the model), has an unknown
  outcome that `catch` does not handle.
- A result that cannot go into the next prompt is a catchable `model_error`. The prompt
  carries each new result twice, as in core, so one result must stay under about 512 KiB.
- `catch` can run after some tools have already acted, so calling the agent again can
  repeat them.
- Known differences: core always offers its built-in tools, at least `search_knowledge`, so
  prompts differ in a default deployment; the shared cases offer core only their own tools.
  Core reports an unexpected exception from a tool as a catchable
  `workflow_execution_error`; here `catch` does not handle it. A value that breaks two
  limits at once can report the other `reason`.
- The [memory tools](#agent-memory) and [protocol tools](#protocol-tools) are part of this package.
  Not included: the built-in knowledge tool, which needs a local embedding model,
  per-call authorization, agent roles, sessions, and a time limit for the whole agent call.

Local evidence: Node 369/369 passes, and the 111 cases pass on ADK and LangGraph. Another
12500 generated scripts give the same results, prompts and tool calls as core's own agent
and `llm` functions; they are not committed. At `cc781d8`
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51718265992)
passed all 23 jobs: Node 369/369 on the runner and in the test image, the root suite with
7,358 tests at 90.39% coverage, and the native and contract suites with 2,851 tests on ADK
and 3,277 on LangGraph. S4-03 remains open.

## Agent memory

`AgentMemory` gives agents the tools `add_memory`, `search_memory` and `delete_memory`, so an agent can
remember something from one workflow to the next:

```ts
const memory = new AgentMemory("/data/memory.sqlite");
await executeLiteralWorkflow(source, input, { model, agentTools: memory.tools("alice") });
```

- The host names the owner of the entries, up to 512 bytes. Neither a workflow nor a model can choose or see another one,
  so give each user or tenant an owner of its own.
- The file belongs to the memory alone. It uses Node's SQLite like [stored runs](#stored-runs), but a file of the one
  is refused by the other. One process at a time can have it open, and only the file's owner can read it. Without a path the
  entries are gone when the memory is closed.
- Memory is not part of a run. Entries stay when the workflow fails, and `memory.forget(owner)` removes all of one owner.
- The rules and limits are core's when a deployment enables `memory.bounds`: 64 KiB of text and 16 KiB of metadata per entry,
  1,000 entries and 16 MiB per owner, 32 words in a query, and at most 100 results. A search finds the entries that contain
  at least one of its words, those with the most words first, then the oldest.
- A request outside these rules stores nothing and is a catchable `workflow_execution_error` with a `reason`, as in core.
- An entry that could not be stored is an unknown outcome that `catch` does not handle. If the process ends during an agent
  call of a stored run, the call is not repeated, so nothing is remembered twice.

Different from core: there is no retention time, the limits are fixed, and a number such as `1.0` counts as `1`.
39 shared cases match core on ADK and LangGraph, also in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51999679078) at `7f14021`. S4-03 remains open.

## Protocol tools

`protocolTools` lets agents call MCP servers over HTTP, A2A agents and single OpenAPI operations:

```ts
const agentTools = protocolTools({ allowedHosts: ["mcp.example.com"] }, [
  { name: "search", call: "mcp", with: { transport: { http: { endpoint: "https://mcp.example.com/mcp", headers } } } },
]);
```

- `with` is what a workflow task would have for the same `call`, and the calls have the rules and limits of
  [`call: mcp`](#mcp-calls), [`call: a2a`](#a2a-calls) and [`call: openapi`](#openapi-calls). The first argument has the meaning of `options.http`.
- The model writes only what the host left open: `parameters`, and for MCP and A2A the `method`. It cannot change the server,
  headers, operation or anything else that the host set. Such a request is a catchable `tool_error` and nothing is sent.
- Without a `method`, MCP uses `tools/call` and A2A sends a message. As in core, a model names A2A methods as the
  protocol does, such as `GetTask`, while the host uses the names of the workflow language.
- The time limit of the tool and that of the policy both apply. When a request was sent and its outcome is not known, `catch` does not handle it.

Different from core: core applies these rules in deployments with original authority or agent roles, and otherwise lets a
model add to the settings of a tool. OpenAPI tools read their description from its address at each call, while core has it in the
deployment's configuration. There are no security profiles, so the host passes a header for its credentials.
21 shared cases match core on ADK and LangGraph for MCP and A2A; the package's own tests cover OpenAPI. This is local
evidence. S4-03 remains open.

## Native events

A workflow can require the native events of its run with the declarations that LangGraph
Python uses:

```yaml
document:
  metadata:
    owa:
      nativeExtensions:
        - {name: langgraph.streams, version: '1.0.0', required: true}
        - {name: langgraph.streams.tasks, version: '1.0.0', required: true}
        - {name: langgraph.streams.messages, version: '1.0.0', required: true}
        - {name: langgraph.streams.tools, version: '1.0.0', required: true}
```

The first reports the data of each scope (`values`) and the result of each task
(`updates`). The others need it and add when a task starts, completes or faults
(`tasks`), the text of model answers (`messages`), and when a tool call of an agent starts,
completes or faults (`tools`). The host passes
`options.onObservation`, a function that receives each event:

```ts
{ mode: "updates", scope: "/do", task_reference: "/do/0/greet", data: { greeting: "hello" } }
```

- Events come from the SDK's own streams in the order it emits them, and all of them
  arrive before the run settles. `scope` and `task_reference` are public workflow
  references. Context, routing, node names and SDK identifiers are left out, and `data` is
  a copy.
- When messages are required, the model's options also contain `publishText(text)`, which
  reports text while the model is still writing. If the model does not use it, a text
  answer or a string `content` is reported once the model has answered. Text is split into
  parts of at most 4096 characters, and the parts of one answer share a random ID. Text
  that comes after the call has ended or was given up is not reported.
- A tool event holds a random call ID, the tool's name and its status. What the tool got,
  returned or failed with is left out. A request for a tool that the host did not pass
  reports nothing, and a call that the run stopped has a start and no end.
- A workflow can declare 1 to 64 events of its own (`custom`) with
  `langgraph.streams.custom@1.0.0` and its bindings in `nativeExtensionData`, as in the
  [guide](native-streams.md). Each is reported just before the `updates` event of its
  root task, with a literal value or the task's result. A task that was skipped reports its
  events too; one that failed does not. They are not published as workflow events.
- Without `onObservation`, a workflow that requires these extensions is rejected with the
  error of an engine that does not have them. An optional declaration then changes
  nothing and, as in Python, reports nothing.
- The function runs in the context the host called from and on the workflow's own thread,
  so a slow one slows the run down. A promise it returns is not awaited. If it throws or
  that promise rejects, it gets no more events and the run goes on.
- A task that is stopped, because another branch failed or the host's graph was aborted, is
  reported as started and never as completed or faulted.

Differences from Python: an event has no `schema`, `id` or `invocation_id`; events are not
stored, replayed or limited in size; and text is not filtered for credentials, because this
component is given none. Tool events come from the component's own agent loop and not from the
`tools` mode of LangGraph JavaScript. The `debug`, `checkpoints` and `subgraphs` extensions and
other data in `nativeExtensionData` are not supported.
ADK rejects all of these extensions.

`tests/fixtures/javascript-native-streams.json` holds 104 runs with 1,163 events, and 168
declarations of which 142 are refused. Node and LangGraph Python match on all of them;
inside a fork, only the order within each scope is compared. Another 278 generated
workflows with 4,192 events, which are not committed, were compared once, before tool events existed:

- 263 gave the same outcome and events.
- 14 gave the same outcome, but a failing fork's other branches were stopped at a
  different point, so one engine reported more of their events than the other.
- In one, two branches failed at almost the same moment, and the engines reported
  different ones as first.

At `dac57fd` [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51731669917)
passes all 23 jobs, with 449 Node tests, the first 49 shared runs and the 11 failing-fork
cases. All 92 shared runs pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`.
The comparison of generated workflows is local. S4-03 remains open.

## Separation from the host's own graphs

A host may use LangGraph itself, so a run is kept apart from the host's graphs in both
directions:

- A node of a host's graph can call `executeLiteralWorkflow`. The host's graph neither
  streams nor checkpoints the run's private state. Aborting the host's graph still stops
  the run before its next step and aborts the `signal` of a call that is running.
- The host's model and tools, and the listeners they add to a call's `signal`, run in the
  context the host called from. A graph that a tool runs with its own checkpointer and
  thread keeps its saved state between calls.

Without this, the SDK treats both as subgraphs: the host's checkpoint store received the
run's data and context, and a tool's graph started from an empty thread on every call.
`engines/langgraph-js/test/calling-graph.test.ts` reproduces both.

The component uses the SDK's own context API from `@langchain/core` 1.5.7. LangGraph
already requires that package, so the manifest now names it and the set of installed
packages does not change.

At `6d709df` [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51724855707)
passes all 23 jobs, with 373 Node tests. The changes to a failing fork and the native
events came later.

## Runtime variables and `catch` conditions

Expressions can use the variables that core defines:

| Variable | Where | Value |
| --- | --- | --- |
| `$runtime` | everywhere | `name`, `version` and `metadata.engine`, which is `langgraph-js`; the version is this package's |
| `$workflow` | everywhere | `id`, `definition`, `input`, `startedAt` |
| `$task` | in a task | `name`, `reference`, `definition`, `input`, `startedAt`; `output.as` and `export.as` also see `output` |
| `$error`, or the name in `catch.as` | in the tasks and conditions of `catch` | `code`, `message`, `status`, `type`, `title`, `detail`, `instance` and any other details of the error |

- `$workflow.input` and `$task.input` are the input before `input.from`, and `$task.output`
  is the result before `output.as`.
- This component stores no invocations, so `$workflow.id` is a new random ID for every run.
- `catch.when` and `catch.exceptWhen` are evaluated after the `errors` filter, and
  `exceptWhen` only if `when` allows the handler. They see the data and context that the
  handler would start from. As in jq, only `null` and `false` are false, so the text
  `"false"` is true. A condition that fails replaces the error with its own
  `expression_error`, which an outer `try` can catch.
- `$secrets` and `$authorization` are undefined, as in core without that configuration.
  Core also accepts `$event` and `$resume_input` in every task and fails when a task
  without an event uses them. Node rejects them before the run.

Expressions can now read the whole definition, so Node applies core's check to all of it.
A whole number outside JavaScript's safe range, even in unused `metadata`, stops the
workflow before it starts with core's `expression_error` and the reason `invalid_json`. An
input with such a number or with too much nesting now gives the same error.

Two small differences remain. Node accepts values nested up to 64 levels deep, and Python
refuses some of them one or two levels earlier. Node also rejects an expression that uses a
variable the workflow has named `__loc__`, which Python replaces with jq's own `$__loc__`.

32 shared cases cover this on Node, ADK and LangGraph Python. Generated workflows that
combine these features, which are not committed, were compared once, including the key order
inside text. All 2,058 on ADK gave the same result as Node. On LangGraph, 4 of 1,443
differed. Three show the key sorting described under [key order](#key-order). In the other,
two branches of a `fork` fail without waiting for anything: both Python engines always
report one of them and Node always reports the other. The specification sets no order
there. The shared cases also pass in [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51784473798) at `9146fd2`; the
comparison is local. S4-03 remains open.

## Retries

`catch.retry` runs `try` again, with core's `limit`, `delay`, `backoff`, `jitter`, `when`
and `exceptWhen`:

- A retry is considered only for an error that `catch` handles. When no retry is left or
  allowed, the handler runs with the last error.
- Each retry starts from the data and context that the last attempt reached, not from the
  start of `try`. Core works this way too, so a task that appends to its input appends
  again.
- `limit.attempt.count` is the number of retries after the first attempt. Without it there
  is no limit except this component's limit of 512 steps, which no `catch` handles.
- `limit.attempt.duration` limits each retry but not the first attempt. `limit.duration`
  counts from the first failure, limits a running retry, and prevents a delay that would
  not end in time.
- A retry whose time is over is stopped, and fails with status 408 and the message `retry
  attempt timed out`. Another retry or the handler may follow. If a model or tool call was
  still running, the call is stopped and the whole workflow fails: the call may have
  acted, so nothing may catch or repeat it.
- Durations are given in days or smaller units. As in core, years, months, weeks and
  expressions are rejected before the run. Policies can also be [named](#named-definitions).

One difference exists between the Python engines. After a retry times out, core and ADK
continue from the state it had reached, and Node does the same. LangGraph Python loses
that state and continues from the state before that retry.

40 shared cases cover retries on Node, ADK and LangGraph Python, and Node tests cover
timing and stopping. Generated workflows with retries, which are not committed, were
compared once, including the key order inside text: 156 on ADK and 162 on LangGraph.
All but one gave the same result as Node; that one shows the key sorting of
LangGraph Python described under [key order](#key-order). The native events of 52
generated workflows with retries were compared with LangGraph Python; one differed, by
which of two failing `fork` branches is reported. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51784473798) at `9146fd2`; the
comparison is local. S4-03 remains open.

## Timeouts

A workflow and every task can have a `timeout`, as in core:

- The time limit of a task covers everything from its `if` to its result, but not
  `output.as` and `export`. The limit of a workflow also covers its input, but not its
  output.
- When the time is over, the tasks inside are stopped. The task fails with status 408 and
  the message `task <name> timed out`. A `catch` around the task may handle that, but its
  own `catch` may not. Nothing handles `workflow timed out`.
- An expression cannot be interrupted. The time is checked when it ends, before another
  task starts.
- If a model or tool call was still running, the call is stopped and the whole workflow
  fails, as with [retries](#retries).
- Durations have the same units as in retries. Core finds a duration it does not accept
  only when the task starts; Node rejects it before the run, along with negative and very
  large ones. Timeouts can also be [named](#named-definitions).

This comparison found a defect in core. If `model.bounds` was configured and a time limit
around a nested scope ended during a model call, both Python engines reported an ordinary
timeout, so `catch` or a retry could repeat a call that may have acted. They now fail the
workflow, as they already did without `model.bounds`.

34 shared cases cover timeouts on Node, ADK and LangGraph Python, and Node tests cover
stopped calls. Generated workflows with timeouts, which are not committed, were compared
once: all 119 on ADK gave the same result as Node, and 136 of 137 on LangGraph; the other
differed by which of two failing `fork` branches is reported. The native events of 52
generated workflows with timeouts match LangGraph Python. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51784473798) at `9146fd2`; the
comparisons are local. S4-03 remains open.

## Named definitions

A workflow can define errors, retry policies and timeouts in `use` and name them in
`raise.error`, `catch.retry` and `timeout`, as in core:

- An unknown name is rejected before the run with core's error. If there are several, both
  report the same one.
- An entry is checked where it is used. Entries that nothing names are not checked beyond
  the official schema.
- `$workflow.definition` and `$task.definition` show the name, not the entry behind it.
- `catalogs`, `authentications` and `secrets` in `use` must be
  empty. Otherwise the workflow is rejected before the run.

19 shared cases cover this on Node, ADK and LangGraph Python, and Node tests cover the
rejections. Generated workflows with named definitions, which are not committed, were
compared once: all 45 on ADK and all 62 on LangGraph gave the same result as Node. The
shared cases also pass in [hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51784473798)
at `9146fd2`; the comparison is local. S4-03 remains open.

## Functions

`call` can run a function that the workflow defines in `use.functions`, as in
[core](reusable-definitions.md):

- A function is one task, which may contain others and call other functions. It gets the
  call's `with`, or else the input of the calling task. The caller continues with the
  function's result and context.
- `then: exit` in the function returns to the caller, and `then: end` ends the workflow.
- The function does not see the loop variables or the caught error of its caller. Errors
  name the task inside the function, such as `/use/functions/fetch/do/0/read`.
- Functions that nothing calls are checked too. Recursive functions, and names that hide a
  protocol or catalog call, are rejected before the run with core's error.
- Every call counts the tasks of its function towards the limit of 256 tasks, and adds one
  level to the limit of eight nested scopes. Core allows more.
- [Native events](#native-events) place a function's scopes below its call, such as
  `/do/0/a/call` and, for a `do` inside the function `fetch`, `/do/0/a/call/fetch/do`. The
  task reference is the one in the definition, such as `/use/functions/fetch`.

LangGraph Python used to stop reporting events when a function started, because core's
event log accepted only references below `/do`. It now accepts those of functions too.

33 shared workflow cases and one model-call case cover this on Node, ADK and LangGraph
Python, and Node tests cover the rejections. Generated workflows with functions, which are
not committed, were compared once: all 53 on ADK and all 56 on LangGraph gave the same
result as Node. Ten shared runs cover the events. Of 73 generated workflows whose events
were compared with LangGraph Python, 71 match. One differs by the [key order](#key-order)
of LangGraph Python, and one is stopped by a 40 ms limit at a point that varies between
runs. The 33 workflow cases and the model-call case also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51784473798) at `9146fd2`, and the ten runs in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51805311906) at `d9d7d3a`.
The comparisons are local. S4-03 remains open.

## Extensions of tasks

`use.extensions` runs tasks before and after others, by [the same rules](task-extensions.md) as in Python, and also when a
stored run continues after a restart. The shared cases of the
[proposed tests](validation-history/s4-04-proposed-tests.md) T43 and T73 to T78 cover it. Three more cover the native events.
They passed locally on 2027-01-01 and in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155885677) at `612a3b0`.

<a id="functions-of-a-catalog"></a>

## Functions of a catalog

A call such as `echo:1.0.0@trusted` runs a function of a catalog in `use.catalogs`. The engine fetches nothing:
the host gives the documents in `catalogFunctions`, by their exact address, in the
[layout of the specification](https://github.com/open-workflow-specification/specification/blob/v1.0.3/dsl-reference.md#catalog).
As in Python:

- A function is one call of HTTP, OpenAPI, MCP or A2A. It cannot call another function or run a program, and may not
  hold credentials. Only a named time limit comes from the workflow that calls it.
- Every address that it calls must be `https`, and its host allowed in `http`.
- Versions are exact. The document, its address and its digest are part of the workflow's fingerprint, so a stored run does
  not continue with a changed function.
- Errors and events name the task that calls it.

Known differences: a document that no workflow could use is refused as soon as the host gives it, also when nothing calls it,
and a catalog with authentication is not supported. `endpoint` is trusted because the host lists each function.

14 shared cases of the [proposed test](validation-history/s4-04-proposed-tests.md) T42, three shared fingerprints and seven Node
tests cover this. They passed locally on 2027-01-01 and in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155885677) at `612a3b0`.

## Ending the workflow from a fork

`then: end` works in a branch of a `fork` at any depth: on the branch task, in nested tasks,
loops and forks, in a `switch` case, in `catch.then` and in a function. As in core:

- The first task that ends the workflow stops the other branches of every enclosing `fork`.
  They take no further step, and the `signal` of a model or tool call that they are running
  is aborted. A `catch` in such a branch does not see the stop.
- The fork's result is the data of the branch that ended, not an array, and its context is
  kept. The transforms of the enclosing tasks and of the workflow still apply.
- A failure of an enclosing task after the end, such as in its `output.as`, still fails the
  workflow. An outer `catch` may catch it, but its tasks do not run. Before, this component ran
  them, also without a fork.
- A `switch` case and `catch.then` end the workflow when they are chosen, so the same holds
  if that task then fails. A `then` on the task itself applies only once the task completed.
- If one branch ends the workflow while another fails, the first of the two decides. When
  both happen at almost the same moment, engines can differ.

22 shared workflow cases and four with calls that are stopped cover this on Node, ADK and
LangGraph Python. Generated workflows that end in many places, most of them in a fork, are
not committed and were compared once: 232 of 247 on ADK and 245 of 255 on LangGraph gave the
same result as Node. In the other 25, a branch fails or reaches a short time limit at almost
the same moment as another branch fails or ends the workflow. Starting one branch later gives
Python's result in 23 of them. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`;
the comparison is local. S4-03 remains open.

## HTTP calls

`call: http` works when the host passes `options.http`. Without it a workflow that calls HTTP
is rejected before it runs. The host decides where calls may go:

| Option | Meaning |
| --- | --- |
| `allowedHosts` | Exact host names or IP addresses, at most 64. Required; there are no wildcards. |
| `allowPrivateAddresses` | Also allows addresses that are not public, such as those of an internal network. Off by default. |
| `timeoutMs` | Limit for a whole call, from the name lookup to the end of the response. 30 seconds by default, at most 120. |
| `maxResponseBytes` | 1 MiB by default, which is also the most. Core allows about 4 MB. |
| `ca` | Certificate authorities to trust instead of Node's own. Certificates are always checked. |

As in core:

- The method, headers, query, body and the three `output` forms work, and `redirect` accepts a
  3xx status as a result. No redirect is ever followed.
- A name is looked up once, every address found must be allowed, and the connection uses
  only those addresses.
- A status outside the accepted range is a `tool_error` with the `status`, which a `catch`
  can select. So are a failed connection, the call's own time limit and a response that is too large.
- `Idempotency-Key` and `X-OWA-Operation-ID` belong to the runtime. A retry sends the same key,
  and every other repetition, such as a loop pass, sends a new one.
- If a task or workflow `timeout` ends while a request is running, the outcome is unknown. The
  workflow fails, and nothing catches or repeats the call.

The address of an HTTP, OpenAPI, MCP or A2A call can be a [template](workflow-expressions.md#templates-in-addresses)
such as `https://example.test/items/{id}`.

Different from core:

- `endpoint.authentication` is rejected. This component holds no credentials.
- A workflow cannot set the headers of the connection itself, such as `Host`. It also ignores
  proxies of the environment, and refuses compressed responses, which it does not ask for.
- A response with a number that JavaScript cannot hold exactly, or that is nested deeper than
  64 levels, fails the workflow with an unknown outcome instead of being changed.
- The key is a hash and has another form than core's. It is new for every run and stays
  the same when a [stored run](#stored-runs) continues. With `output: response`, the headers that the client adds itself also differ.

87 shared workflow cases run against a local server on Node, ADK and LangGraph Python, and
compare the requests as well as the results. Node tests cover the address, certificate, size and
time limits. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`.
S4-03 remains open.

## OpenAPI calls

`call: openapi` works under the same `options.http`, for the description and for the operation.
A call reads the description, finds `operationId` in it and makes the request that it defines.
This is core's bounded profile, not support for OpenAPI in general.

As in core:

- OpenAPI 3.0.3 and 3.2.0 as JSON or YAML, at most 1 MiB, 10,000 values and 32 levels.
- Parameters in the path, query, headers and cookies, in the default style of each. They are
  checked against their schemas before the operation is sent.
- The first server, with the defaults of its variables, and references within the document.
- Not supported, and refused before the operation is sent: request bodies, references to other
  documents, other parameter styles, and schema keywords outside a short list, such as `pattern`.
- If the description defines the response, its media type and JSON schema are checked.
- Both requests share one time limit. A failure before the operation is sent, also of the
  description, is a `tool_error` that `catch` and `retry` can handle. Every attempt and every
  loop pass reads the description again.
- After the operation was sent, a status that is not a success is also a `tool_error`. Without a
  status, or with a response that does not fit the description, the outcome is unknown: the
  workflow fails, and nothing catches or repeats the call.

Different from core:

- An operation that needs a credential is refused, and so is `authentication`. This component
  holds no credentials.
- `document.endpoint` as an object, such as `{uri: ...}`, is rejected before the run. Core fails
  when it reaches the call.
- YAML that YAML 1.1 and 1.2 read differently is refused, such as an unquoted `yes` or `010`.
- `%2e` counts as a dot in a path, because a JavaScript `URL` treats it as one. A path with such
  a segment is refused.
- A description cannot define the headers of the connection itself, such as `Expect`.
- The limits of [HTTP calls](#http-calls) for numbers, nesting and compressed responses apply.

225 shared workflow cases run against a local server on Node, ADK and LangGraph Python and
compare both requests and the result. Node tests cover the differences and limits. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`; S4-03 remains open.

## MCP calls

`call: mcp` works under the same `options.http`, for MCP servers that are reached over HTTP. A
call is one request of protocol version `2026-07-28`, as in core. There is no handshake, and
nothing reconnects or repeats a request.

As in core:

- The seven methods of the workflow language: `tools/list`, `tools/call`, `prompts/list`,
  `prompts/get`, `resources/list`, `resources/read` and `resources/templates/list`.
- The answer is JSON or an event stream with exactly one message. It must fit the method. Fields
  that MCP does not define are dropped.
- Two answers are a `tool_error` that `catch` and `retry` can handle: a protocol error and a
  tool's own error. The server's message is not passed on, only the `reason`.
- So is every failure before the request is sent. After that the outcome is unknown for any other
  answer, an error status or a timeout: the workflow fails, and nothing catches or repeats the call.
- A server that asks for more input gets none, and the outcome is unknown.
- `timeout` can shorten the host's limit. It is an object such as `{seconds: 5}`. Core does not
  accept ISO 8601 text such as `PT5S` here, although the schema allows it.
- `transport.options`, and client fields other than `name` and `version`, are refused.

Different from core:

- `transport.stdio` and `authentication` are always rejected before the run.
  This component starts no processes and holds no credentials.
- A header that cannot be sent is a `tool_error`, because nothing was sent. In core the outcome is
  unknown.
- Content without its `type` does not fit. Core guesses the type.
- For a malformed request for more input, the `reason` can differ.
- The parameter `task` of older protocol versions is refused.
- The Python client converts some values of the wrong type, such as `isError: "yes"`. This
  component refuses them.
- The limits of [HTTP calls](#http-calls) for numbers, nesting and compressed responses apply.

The shapes of the results are written out in `src/mcp-call.ts`. The official JavaScript SDK does
not give core's results: it fills in a missing `content`, refuses data that is not valid Base64
and keeps unknown fields.

290 shared workflow cases run against a local server on Node, ADK and LangGraph Python and
compare both requests and the result. The server is a script, not an MCP implementation. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`; S4-03 remains open.

## A2A calls

`call: a2a` works under the same `options.http`. A call is one JSON-RPC request of A2A 1.0 to an
agent, as in core. If the workflow names an `agentCard`, the card is read first with a `GET`
request, and its first JSON-RPC interface of version 1.0 without a tenant says where the agent is.
Both addresses must be on an allowed host, and the time limit covers both requests.

As in core:

- Seven methods of the workflow language: `message/send`, `message/stream`, `tasks/get`,
  `tasks/list`, `tasks/cancel`, `tasks/resubscribe` and `agent/getAuthenticatedExtendedCard`. The
  four methods for push notifications are a `tool_error`.
- A message without a `messageId` gets one that is the same for every attempt to send it. Its
  `role` is the user's, and `skillId` goes into its `metadata`.
- A stream is read to its end and returned as a list. It holds one message, or a task and its
  updates until the task ends or waits for someone.
- Results have the form that the official Python SDK gives them: names in camel case, dates in UTC,
  and no fields that have their default value. Unknown fields are refused. So are results about
  another task or conversation than the one in the request.
- The agent's own error is a `tool_error` with its `code`, but without its text. So is every
  failure before the request is sent, such as a card that cannot be read or used. After that the
  outcome is unknown for any other answer, an error status or a timeout: the workflow fails, and
  nothing catches or repeats the call.
- `agentCard.endpoint` is text or an expression. Core does not accept an object here, although the
  schema allows it. This component rejects one before the run.

Different from core:

- `authentication` is always rejected before the run. Braces in the address that a card names are a
  `tool_error`.
- The Python client converts some values of the wrong type, such as `totalSize: "5"`, and accepts a
  field that is given under both of its names. This component refuses them.
- The limits of [HTTP calls](#http-calls) for numbers, nesting and compressed responses apply.

The fields of the messages are written out in `src/a2a-types.ts`, so the package needs no A2A SDK.

441 shared workflow cases run against a local server on Node, ADK and LangGraph Python and
compare both requests and the result. The server is a script, not an A2A implementation. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`; S4-03 remains open.

## Child workflows

`run: workflow` works for the workflows that the host passes in `options.workflows`: up to 256
definitions as JSON or YAML text. Without them every address is unknown. All of them are checked
before the run, so one that this component cannot run rejects the call, even if nothing starts it.

As in core:

- `namespace`, `name` and `version` find the workflow. `latest` is the highest version by the
  rules of Semantic Versioning. If two versions are equally high, it is a runtime error. An unknown
  address is a configuration error with status 422. The same address cannot be used twice with
  different content.
- The child gets `input`, whose expressions the parent evaluates, or else the task's input. It has
  its own context, `$workflow` and ID, and the parent sees only its output.
- An error in the child is a runtime error at the `run` task. It holds the child's error and ID, and
  the parent can catch it. This includes a call whose outcome is unknown: outside the child, the
  error can be caught and the child started again. That is a new run with a new ID, and its calls
  are new operations.
- `end` in the child ends only the child. If the parent stops, the child stops too. A time limit in
  the parent that ends during a child cannot be caught, because the outcome is unknown.
- One run can start 1,000 children, up to 32 levels deep. More is an error that can be caught.
- The host sees one native task for the child, and no events from inside it.

Different from core:

- `await: false` needs a [stored run](#stored-runs) and is rejected before any other. `return` and the other
  kinds of `run` are always rejected.
- Core stores each child as an invocation of its own. Here a stored run keeps the children that it waits for, as a
  part of the run.
- A result or error that comes close to the 64 levels that core can store may be refused at a
  slightly different depth.

With `await: false` the task's output is its input, as in core, and the child goes on by itself:

- It is a stored run of its own, named by its ID, and stored together with the output of the task. A crash neither loses
  it nor starts it twice.
- It does not end with its parent, whether that one completes, fails or is cancelled, and its own failure does not
  reach the parent. `store.cancel` ends it by its name.
- `options.onRun` receives its outcome. After a restart `store.unfinished()` lists it with the name of its `parent`, and
  the host continues it like any other run.
- At most 16 of them go on at once in a process, and the others wait. The limits of 1,000 children and 32 levels count over the
  first run and everything that it led to.

103 shared workflow cases compare the result, the model's prompts and which HTTP requests are the
same operation on Node, ADK and LangGraph Python, and two more compare the native events with
LangGraph Python. The shared cases also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060) at `f6da5e1`; S4-03 remains open.

## Emitted events

`emit` publishes one event through `options.events.publish`, which the host supplies. Without it a
workflow with an `emit` task is rejected before the run. This package has no connection to an event
broker.

As in core:

- `event.with` can use expressions, and the task passes its input on unchanged. The workflow
  continues once the event is published.
- An event without an `id` gets a new one each time, also in a retry. Its `source` is then
  `urn:open-workflow-agent:<workflow name>:<version>`, and its `time` is the current one. An `id` or
  `source` that is empty counts as missing. Fields that the language does not name are extension
  attributes.
- An event with an attribute of the wrong type, without a `type`, with an ID over 1,024 characters
  or larger than 1 MiB is an `event_validation_error` with status 400. The host does not see it.

The host's function decides what published means:

- When its promise resolves, the event is published.
- An `EventRejectedError` says that it was not, and a workflow can catch it. The function should
  throw one if `source` and `id` are known with other content, which core refuses.
- After any other error, or 30 seconds without an answer (`options.eventTimeoutMs`), the outcome is
  unknown. The workflow fails, and nothing catches or repeats it.

Different from core:

- Core stores each event together with the state of the workflow. This component stores nothing, so
  delivery is up to the host.
- `specversion` is not added. It belongs to how the host sends the event.

147 shared workflow cases compare the result and the published events on Node, ADK and LangGraph
Python, and one more compares the native events with LangGraph Python. They also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51940452337) at `8e38fd7`;
S4-03 remains open. The tracker's row for `emit` itself, `P-AS145`, stays unmapped, because it also
needs tests on differences in the schema.

## Waiting

`wait` pauses its branch of the workflow and passes the data on unchanged. As in core:

- The duration is an object with units, ISO 8601 text such as `PT1M30S`, or an expression. Years,
  months and weeks have no fixed length: the task fails with `invalid duration` when it starts.
- An expression can also give a number of seconds, text such as `500ms` or `2 h`, or null for no
  wait. A negative total does not wait.
- A timeout, another branch that fails or wins, or the end of the workflow ends a wait early.

Different from core:

- A waiting run stays in memory, so its process must keep running or be started again when the wait
  ends. Core needs no process meanwhile. The capabilities say `waits: "in_process"`. The wait of a
  [stored run](#stored-runs) survives a restart and still ends at its original time; any other wait ends
  with the process.
- Nothing outside the workflow can end a wait early, so `$resume_input` is rejected before the run.
- An object that is no duration appears as JSON in the error message, and as a Python value in core.
- A number in a text, as in `{seconds: "1.5"}`, must be an ASCII decimal number.

91 shared cases compare the result, and for 13 of them also the least time, on Node, ADK and LangGraph Python.
S4-03 remains open.

## Listening

`listen` waits for events and passes on what it took. Only a [stored run](#stored-runs) can listen;
without `options.storage` such a workflow is rejected before the run. The host gives the events to the store:

```ts
store.receive({ type: "order.paid", source: "urn:shop", id: "17", data: { total: 5 } });
```

An event is stored when `receive` returns, and every run of the file with the same [owner](#owners) can take it, also one that starts
later. This package has no connection to an event broker. An event that a workflow emits reaches
listeners only if the host's `publish` function passes it to `store.receive`.

As in core:

- `to` can be `one`, `all` or `any` filter, and `any` can have an `until`: a condition, or events that end
  it. The event that ends it is not part of the output.
- In `with`, text is a regular expression for the attribute, `${ }` is a condition on it, and any other
  value must be equal. `correlate` compares values from the event with each other or with `expect`.
- `read` gives the `data`, the `envelope` or `raw` text. `foreach` runs its tasks for each event before the
  next one is looked at, with `item` and `at`, and its `output` and `export` apply to each event.
- A listener starts after the last event that its workflow has taken, so a retry or a second `listen` does
  not take the same event again. An event that no listener took can still be taken by a later one.
- An event with a known `source` and `id` is the same event. With other content it is refused with an
  `EventRejectedError`, and so is an invalid event. A missing `id`, `source` or `time` is filled in.
- The file keeps up to 10,000 events with 64 MiB together. When it is full, `receive` refuses new ones.

After a restart, events that were taken stay taken, `foreach` continues where it was, and a time limit has
gone on. `store.forgetEvents(before)` removes the events received before a time, except those that a
listener of an unfinished run has not read. Nothing is removed by itself.

Different from core:

- `$event` is rejected. In core it also stays visible in later tasks.
- Two listeners in branches of the same `fork` both get an event that fits both. In core
  that depends on the engine.
- All runs of a file see all its events. Core separates them by trust scope.
- Decisions on approvals are refused, because there is no approval service here.
- Numbers in `raw` text look as in JavaScript, such as `1` for `1.0`.
- A listening run stays in memory, like one that [waits](#waiting).

185 shared cases compare the result, and which events are refused, on Node, ADK and LangGraph Python; 35 of
them were generated at random. They also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51999679078) at `7f14021`. S4-03 remains open.

## Run identity

`options.onInvocation` receives the public identity of a run before its first task, and then that of each workflow
that it starts:

```ts
await executeLiteralWorkflow(source, input, {
  session: "conversation-7", user: "customer-12",
  onInvocation: ({ invocationId, workflowFingerprint }) => log(invocationId, workflowFingerprint),
});
```

| Field | Meaning, as in core |
| --- | --- |
| `invocationId` | A new ID for each run and each child. Expressions read it as `$workflow.id`. |
| `sessionId` | `options.session`, or a new ID. A child has a session of its own. |
| `userId` | `options.user`, also for children, or `null`. It is a note and gives no rights. |
| `workflowName`, `workflowVersion` | From `document`. |
| `workflowFingerprint` | SHA-256 of the definition and of the schema documents that it uses. |
| `parentInvocationId`, `parentTaskReference` | The invocation and task that started a child, or `null`. |

- The fingerprint is the same on all engines, so it tells whether two of them run the same workflow. The order of
  keys and the choice of YAML or JSON do not change it; `1` and `1.0` are different. The two YAML parsers read a few plain
  values differently, such as `010`, `1_000` or `1e3`. A workflow with such a value has another fingerprint here, because it is
  another workflow. Quote the value or write a plain decimal number.
- A stored run keeps its identity after a restart and reports it again, also when it has already ended. Another `session` or
  `user` for the same run is a `conflict`; leaving them out is not.
- Runs of a [schedule](#schedules) have a session of their own and no user, as in core.
- An error of `onInvocation` is ignored.
- Core also records the engine, its private execution reference and the status. This package has no API server, so that part is
  left to the host.

24 [shared cases](../tests/fixtures/invocation-identity.json) compare fingerprints and the identities of children on Node,
ADK and LangGraph Python, also in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51999679078) at `7f14021`. S4-03 remains open.

## Owners

If one host serves several customers, `options.owner` says whose run it is. This package does not authenticate anybody: the
host does, and passes the name on. The rules are core's:

```ts
await executeLiteralWorkflow(source, input, { owner: "customer-12", storage: { store, run } });
store.receive(event, { owner: "customer-12" });
```

- An event only reaches runs and schedules of the owner that `store.receive` got. What the event itself says about an owner or a
  tenant does not count. The same `source` and `id` for two owners are two events.
- Children, also those that nothing waits for, and the runs of a schedule belong to the same owner. The host's `publish`
  function gets the `owner` of the run that emits an event.
- A stored run or schedule is not given to another owner, whether it has ended or not: that is a `conflict`. Unlike with `session`
  and `user`, leaving the owner out is another owner too. `store.unfinished()` and `store.schedules()` therefore list the `owner`,
  and the host passes it on to continue them.
- Without `options.owner` everything belongs to the owner `anonymous`, as in core, and works as before.
- The names of runs and schedules are shared by all owners, and so are the limits of the file. `store.cancel` and the other methods for
  the host do not ask for an owner. The host checks who may use them.

[Four shared cases](validation-history/s4-04-proposed-tests.md#proposed-tenant-run) with a restart give the same result on Node, ADK and
LangGraph Python, also in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51999679078) at `7f14021`.

## Lifecycle events

`options.onLifecycleEvent` receives core's common lifecycle events of the run and of the workflows that it starts, in
order: `WorkflowStarted`, `WorkflowWaiting`, `WorkflowResumed`, `WorkflowCompleted`, `WorkflowFaulted`,
`WorkflowCancelled`, `TaskStarted`, `TaskWaiting`, `TaskCompleted`, `TaskFaulted`, `TaskRetried` and `TaskCancelled`.
Each is a CloudEvent in the form that core's event stream has:

```json
{
  "specversion": "1.0", "id": "…", "source": "urn:open-workflow-agent:lifecycle",
  "type": "com.openworkflow.agent.lifecycle.task.completed.v1", "subject": "<invocation ID>", "time": "…",
  "datacontenttype": "application/json", "dataschema": "urn:open-workflow-agent:schema:lifecycle:1",
  "data": {
    "event_id": "…", "event_type": "TaskCompleted", "status": "completed", "duration": 0.004,
    "invocation_id": "…", "session_id": "…", "workflow_name": "order", "workflow_version": "1.0.0", "engine": "langgraph-js",
    "task_name": "pay", "task_reference": "/do/0/pay"
  }
}
```

- An event holds names, references, numbers and an error's `code`. It has no inputs, outputs, error messages or user.
- What the callback throws is ignored. A slow callback slows the run down.
- A stored run that goes on after a restart starts again with `WorkflowStarted`, and its unfinished tasks with
  `TaskStarted`, as in core. A call for a run that has already ended reports nothing.
- These events are not kept. If the process stops, the host may have missed the last ones; the stored outcome counts.

Different from core:

- `operation_id`, `progress` and the events about progress, received events, catalogs and sandboxes are missing.
- A wait does not suspend the run here, so `WorkflowStarted` is not repeated after it, and a workflow that waits for a
  child does not report that.
- A listener that an event wakes without matching does not report again that it waits.
- Every task that is stopped gives `TaskCancelled`, with the `reason` `workflow_end` or `cancelled`. In core that depends on the engine.
- `store.cancel` of a run that no process has gives no event, because nobody observes it.

25 [shared cases](../tests/fixtures/invocation-identity.json) compare the events and their order on Node, ADK and LangGraph
Python, also in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51999679078) at `7f14021`. S4-03 remains open.

### In the form of the specification

`options.onSpecificationEvent` receives the same changes as the events that Open Workflow 1.0.3 defines, such as
`io.serverlessworkflow.task.completed.v1`. Without it nothing changes. The [API guide](api.md#lifecycle-events-of-the-specification)
says what they hold and which ones never come. That is the same here, with two differences:

- The events are not kept: the host gets each one once in a process. After a restart it can get one again, with the same ID.
- `workflow.started`, `task.created` and `task.started` that are repeated also keep their time.

32 [shared cases](../tests/fixtures/invocation-identity.json) compare the events, their order and their errors on Node, ADK
and LangGraph Python, also in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/52011827850) at `1e1777b`. Seven of them are
only compared in this form, because the common events of a long wait differ. S4-03 remains open.

## Stored runs

By default a run exists only in memory. With `options.storage` it is kept in a file, and the same
call continues it after a crash or restart:

```ts
const store = new WorkflowStore("/data/runs.sqlite");
await executeLiteralWorkflow(source, input, { model, storage: { store, run: "order-17" } });
```

The file is a SQLite database that Node itself reads and writes (`node:sqlite`), so there is no new
dependency. LangGraph's own checkpoints hold the position and data of every scope. A second table holds
what LangGraph cannot know: start times, the ends of waits, calls that were sent and their answers, the
decision of a fork, errors that were caught, and events that were taken. The file also has the
[events](#listening) that the host received.

How a call ends:

- With the output, or with a `WorkflowExecutionError`: the run has ended. Its outcome is stored, and the
  same call gives it again without running anything. The records of its tasks are removed.
- With a `RunStoreError`: the run has not started or not ended. Its `reason` is `in_use` (another process has the
  file, or the run is active), `conflict` (this name was used with another workflow, input, session or user, or with
  other schema documents that the workflow uses), `stopped` (the store was closed or the caller gave up) or `failed` (the file cannot be used).

What a continued run keeps to:

- A call, event or child workflow that has ended is not started again; its stored answer or error counts.
- If the process stopped between sending a call and storing its answer, nobody knows what the call did.
  The run then fails with `workflow action has an unresolved execution intent`, as in core, and `catch`
  cannot handle that. Nothing is sent twice.
- A wait or a delay before a retry ends when it would have ended. Time limits go on while no process has the run.
- The branch that won a fork has won, and an error that was caught stays that error.
- `$workflow.id`, start times, and the step and child limits continue.
- A child workflow that has started must still be the same definition. Whether the model, tools and
  allowed hosts are the same is up to the host.

- `store.unfinished()` lists the runs to continue, each with its workflow, its input and, if it has one, its [owner](#owners).
- `store.close()` lets running calls finish, starts nothing new and leaves the runs to be continued. A
  caller that gives up, such as an aborted graph, also stops a running call, which then stays
  unresolved unless it still gives an answer.
- `store.cancel(run)` ends a run for good, also one that no process has at the moment. When it returns, the
  outcome is stored: the same call gives an `invocation_cancelled` error with core's message, and no
  event or restart continues the run. An active run then stops its waits, calls and child
  workflows, and `catch` cannot handle that. What a stopped call did elsewhere stays unknown, and the error does not
  say so. The result is `false` if there is no such run or it had already ended; its outcome then stays.
- `store.forget(run)` removes the outcome of a run that has ended. Nothing is removed by itself.

Limits:

- One process at a time can have the file open. SQLite's lock ends with the process, also if it is
  killed. This needs a disk of the same machine: locks on network drives are not reliable.
- The file holds workflows, inputs, results, prompts and errors as readable text. The store creates it with
  mode `0600`, so only its owner may read it. Values are stored as plain JSON, because LangGraph's own format creates objects from
  data that looks like them.
- After any failure of the file nothing more is written and no run goes on until it is opened again.
- A workflow that requires native events is rejected with `storage`, because the events from before a
  restart would be missing.

Different from core:

- Core has leases, PostgreSQL, an invocation API and background supervision. Here the host
  names the run and calls again. The run has the same [public identity](#run-identity).
- A run cannot move between this package and the Python engines.

The tests stop runs at writes of their file and compare the continued run with one that was never
stopped: result, calls and events. Six workflows cover tasks of every kind, retries, time limits, child
workflows, forks with calls in flight, and listeners; locally they were stopped at every write, and the package's own
tests take every 1st to 11th. HTTP, OpenAPI, MCP and A2A requests are stopped at every write there. A
sample of stops also passed for most shared cases of literal execution, forks, model calls and child
workflows. One more test kills another process with `SIGKILL`. Except for listeners, the package's own tests also pass in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51947945217) at `a023183`. S4-03 remains open.

## Schedules

`runSchedule` follows the `schedule` of a workflow. The schedule and its runs are kept in the
file of a store, and the same call continues them after a crash or restart:

```ts
const store = new WorkflowStore("/data/runs.sqlite");
await runSchedule(source, input, { model, storage: { store, schedule: "daily" }, timezone: "Europe/Berlin", onRun });
```

The rules are those of core:

- `every` starts a run each time the interval is over, also while earlier runs go on. A run that fails changes nothing.
- `after` starts a run when the interval is over since the last one ended. If one fails or is cancelled the schedule ends with it.
- `cron` has five fields and starts runs in the given time zone, or in UTC.
- `on` starts a run each time its events are complete. The input of the run is the list of them, read as
  `read` says. Events that came before the schedule count too, and each one counts for one run at most.
- The first run of `every`, `after` and `cron` comes when the first interval is over or at the first time of `cron`.
- All runs that were due while no process had the schedule are made up. At most 16 go on at the same time, and
  the others wait.

A run and the time of the next one are stored together, so a crash neither loses a run nor starts one twice. The runs
are [stored runs](#stored-runs) with the name of the schedule and a number, such as `daily/1`, and `onRun` receives
their outcomes.

- The call ends with the status `cancelled` or `faulted` when the schedule has ended. If the store closes it rejects
  with a `RunStoreError`, whose reasons are those of stored runs.
- `store.schedules()` lists the schedules to continue. `store.unfinished()` does not list their runs.
- `store.cancelSchedule(name)` ends a schedule and all its runs for good. `store.forgetSchedule(name)` removes one that has
  ended. The outcomes of its runs stay until `store.forget(run)` removes them.
- If an expression in `on` fails, the call rejects with its error. The schedule stays, and the same call fails again.

Different from core:

- `executeLiteralWorkflow` runs a workflow with a `schedule` once, now, as core's invoke API does.
- `cron` takes `*`, numbers, names, lists, ranges and steps. Core's parser also takes forms such as `L`, `5#2`, `?`
  and `22-4`, and reads `1-1` and `59/5` as whole ranges. These are rejected here.
- When clocks go forward, a time that does not exist is made up at once, unless the schedule names every hour. Core
  also adds a run in two rare cases: after a skipped midnight if only some days match, and when clocks change by
  half an hour.
- `on` with `all: []` is rejected, because it would start runs without end. `$context` and `$event` are rejected in `on`.

144 shared cases compare cron expressions, time zones and clock changes with core, and
[nine more](validation-history/s4-04-proposed-tests.md#proposed-schedule-run) kill the process of a schedule on all three engines.
The package's own tests cover the rest: failures, limits, cancellation and the kinds of events. All passed in
[hosted CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51976362278) at `5b73d9e`. S4-03 remains open.
