# S4-04 finite native outcome comparison candidate

The final frozen `5310f5a` CI run passes all 22 jobs, including required
three-runtime outcome comparison job `121177010650`. Its 13 actual native
outcomes have matched source, exact SDK/runtime versions and fixture/schema
bytes. Full S4-04 and all 443 proposed/774 schema criteria remain unverified.
The separate PostgreSQL run is partial because of the subsequently repaired
process fixture; a full green merged-source qualification is not claimed.

Current integration: see the [main checkpoint](validation-history/main-integration-2026-10-25.md)
for current results, the final hosted-fixture repair and remaining gates.
The full task stays open. Earlier counts and pending statements below are
retained development history, not additional current acceptance claims.

Status: authored; full S4-04 remains open. This candidate compares the 13 exact
shared literal success/fault fixtures across actual ADK, LangGraph Python and
LangGraph JS. It does not run all proposed tests, establish public identity or
durability parity, or promote any of the 443 proposed or 774 schema criteria.

Each independent native environment captures actual public outcome projections:
completed output or the common structured error. Captures retain the full
source commit, exact SDK version, runtime version, both fixture byte hashes and
official schema byte hash. Python capture checks SDK availability, restricts
fixture operations to the literal profile before execution and uses deterministic
models with zero model calls. JavaScript executes actual native graphs using
the same canonical fixture definitions. No private plan, native checkpoint,
business credential or model-provider call is introduced by the capture tool.

The comparison requires all three distinct native reports, one source commit,
the source-pinned SDK versions, Python 3.12/Node 24, identical fixture/schema
hashes and every expected success/fault case. Canonical finite JSON comparison
preserves type differences such as boolean versus integer. Missing, duplicate,
mixed, altered, private/extra-field and non-finite evidence rejects. Report files
are bounded to 4 MiB; errors do not reproduce untrusted artifact data. A failed
comparison leaves an existing output file unchanged.

The existing optional CI switch still controls execution. Native capture runs
inside each existing independent SDK job; JavaScript capture runs after its
package tests. A required aggregate job downloads the three reports from the
same CI run and retains a small comparison artifact with explicit false values
for full conformance, public identity and durability parity. Source metadata is
supplied by the checkout's trusted workflow context; the JSON reports are
diagnostics, not standalone authenticated attestations or execution authority.
Existing release gates continue to require overall CI success.

Synthetic validator/CLI tests cover the report boundary and do not prove a
native runtime. Actual capture and coherent hosted qualification remain pending.
The source research rows and coverage bridge remain unchanged and unverified.

The source-label guard now checks the actual Git checkout in both development
capture tools before fixture execution or output. Git runs with fixed arguments,
a filtered environment and a five-second bound; it is development evidence
collection, not a workflow execution path. An initial manually mislabelled local
Node report is retained as invalid evidence and will not be used as acceptance.
Python reads every shared source explicitly as UTF-8; the local Windows default
is cp1252, so locale-dependent decoding would change the Unicode fixture.
The boundary/CLI/Unicode selection passes 24 tests, and the Node package passes
49 tests including rejection of an unverified checkout without replacing an
existing report. Actual native captures remain required.

The first actual Windows capture cohort at
`50c257b94d6a1dba9ba32bc051c604141f16c63a` matches all 13 outcomes on ADK 2.7.1,
LangGraph Python 1.2.11 and LangGraph JS 1.4.21. Its raw files remain under
`tmp/javascript-sandbox-20261025/50c257b/`. That cohort used the same Windows
fixture bytes across all three producers; its raw hashes differ from the Git
blob bytes because of CRLF checkout conversion. The next candidate pins these
fixtures to LF on every platform, requires a clean checkout, and will regenerate
portable capture evidence. Expected ADK error-node tracebacks are quieted only
inside declared-fault development captures; outcome verification is unchanged.

The corrected portable Windows cohort at
`7d1a37b0b405a9a251049433ff8f918485db2911` independently captures and matches
all 13 outcomes on those three pinned SDKs. Fixture bytes match the Git blobs;
the reports and aggregate are retained under
`tmp/javascript-sandbox-20261025/7d1a37b/`. This qualifies the local literal
comparison only. Hosted Linux execution and the broader S4-04 criteria remain
pending.

## Case set grown to 111 (2026-11-01)

The shared fixture set now has 111 cases (80 success, 31 fault) after adding literal
`try`/`catch`, `fork`, jq `set` expression, `switch` and `for` coverage (see
[the S4-03 scope](s4-03-javascript-execution-acceptance.md#literal-trycatch-local-development-result)).
The hosted [exact-source comparison](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51665334897)
passes for this set at `ed70e43`. No proposed-test or schema-constraint bridge row
is promoted.

## Case set grown to 172 (2026-12-24)

Task and workflow data flow, string data and nested transitions add 61 cases, for 133
success and 39 fault cases; see [the S4-03 scope](s4-03-javascript-execution-acceptance.md#task-data-flow).
The CI aggregate test now expects 172 outcomes. The hosted
[exact-source comparison](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51673614007)
passes for this set at `5f7b971`. No bridge row is promoted.

## Case set grown to 198 (2026-12-24)

Inline data schemas add 26 cases, for 149 success and 49 fault cases; see
[the S4-03 scope](s4-03-javascript-execution-acceptance.md#data-schemas).
The CI aggregate test now expects 198 outcomes. The capture still rejects external
schema resources. The hosted [exact-source comparison](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51683258355)
passes for this set at `601381b`. No bridge row is promoted.

## Case set grown to 352 (2026-12-25)

[Key order and jq's command-line functions](s4-03-javascript-execution-acceptance.md#key-order)
add 6 cases,
[runtime variables and `catch` conditions](s4-03-javascript-execution-acceptance.md#runtime-variables-and-catch-conditions)
add 30,
[retries](s4-03-javascript-execution-acceptance.md#retries) add 36,
[timeouts](s4-03-javascript-execution-acceptance.md#timeouts) add 30,
[named definitions](s4-03-javascript-execution-acceptance.md#named-definitions) add 19 and
[functions](s4-03-javascript-execution-acceptance.md#functions) add 33, for 280 success and
72 fault cases. The CI aggregate test now expects 352 outcomes. The capture now accepts
`timeout`, which can only stop a workflow or task, errors, retry policies and timeouts in
`use`, and calls of functions in `use`, whose tasks it checks like all others. The Python
reports must match the recorded text exactly; the Node report may write a whole number such
as `0.0` only as `0`, which is the same number in JSON.
The hosted [exact-source comparison](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51784473798)
passes for this set at `9146fd2`. No bridge row is promoted.

## Case set grown to 374 (2026-12-25)

[Ending the workflow from a fork](s4-03-javascript-execution-acceptance.md#ending-the-workflow-from-a-fork)
adds 22 cases, for 300 success and 74 fault cases. The CI aggregate test now expects 374
outcomes. The hosted [exact-source comparison](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51805311906)
passes for this set at `d9d7d3a`. No bridge row is promoted.

## Case set grown to 411 (2026-12-25)

A [`catch` without `do` and two transitions](s4-03-javascript-execution-acceptance.md#catch-without-tasks)
add 37 cases, for 334 success and 77 fault cases. The CI aggregate test now expects 411
outcomes. The hosted [exact-source comparison](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/51850916060)
passes for this set at `f6da5e1`. No bridge row is promoted.
