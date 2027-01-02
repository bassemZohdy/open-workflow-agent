# Project Context

## Source of Truth

- `Project Definition.md` — architecture/product contract.
- `PROJECT.md` — verified implementation and release state.
- `TODO.md` — ordered backlog and any blocked-task deferrals.
- `AGENTS.md` — mandatory repository/contributor rules.

## Release candidate v0.3.0 — 2027-01-02

Prepared, not published. `v0.2.0` stays the current formal release until the publication is recorded here. The versions of all packages,
images and documents are set to `0.3.0`. The candidate contains `main` at `3f4ecd3` and only changes versions, release documents and
the version that MCP clients announce.

An upgrade was tried with the 0.2.0 server and a SQLite database on both engines. Approvals and memory are kept. Waiting invocations and schedules
of 0.2.0 are refused, and the [upgrade notes](docs/troubleshooting.md#upgrade-notes) say what to do. An upgrade with PostgreSQL was not tried.

Publication needs the decision of the owner, and then, in this order:

1. Set the repository variables `OWA_AUTOMATIC_CI` and `OWA_AUTOMATIC_RELEASES` to `true`. The release workflow starts only after a CI run that
   a push to `main` started, and not after one that was started by hand.
2. Merge the release pull request, and put the tag `v0.3.0` on the merge commit before its CI run ends.
3. Record the run numbers and the digests of the four images here, and say that `v0.3.0` is the current formal release here and in
   `Project Definition.md`.

While both variables are `true`, each further push to `main` that starts CI also publishes `latest`. Rollback references are the images of
[v0.2.0](#formal-release-v020--2026-09-12).

## Development cleanup — 2026-10-25

Automatic validation jobs now require `OWA_AUTOMATIC_CI=true`; manual validation
remains available. Automatic publication separately requires
`OWA_AUTOMATIC_RELEASES=true` and retains its existing exact-source release gates.
Repository variables and branch protection were not changed. Manual qualification
uses frozen branches so later development pushes do not cancel its runs. The
automation change itself does not promote any task or feature. See the [review and remaining gaps](docs/development-cleanup-2026-10-25.md)
and [automation controls](docs/development.md#fast-development-and-optional-automation).

## Current backlog delivery mode

Audited 2026-12-24. **31 of 37 tasks are verified; 6 remain open. None is deferred.**
Eleven of the original 17 open tasks are verified. The user kept S4-09/S4-10/S4-11
conditional. The three ready tasks are S4-02, S4-03 and S4-04.

The full green `d72781f` checkpoint verifies eight finite task scopes. The full
green `f66cd23` checkpoint adds S3-03 operation/background adapters, S4-05 bounded
history/tracing/metrics/provenance and S4-07 release/rollback gates. Its CI attempt
2 retains the original Windows file-read failure and successful targeted retry.
Root has 5,197 passes and 90.26% coverage; all six workflows pass. See the
[qualification record](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-f66cd23).

The [main integration record](docs/validation-history/main-integration-2026-10-25.md)
tracks PR #64 and keeps accepted task evidence separate from later candidates.
PR #64 is merged at `f013a2e`. The final `5310f5a` results pass all 22 CI jobs
(5,236 root passes, 90.25% coverage), Framework, External Sandbox, Security and
Docs, including the three-runtime literal comparison. PostgreSQL has ten
successful jobs and the native fixture failure caused by a missing hosted
process API. Its repair is merged and passes eight Linux store/routing/scope
cases without that API and four Windows PostgreSQL cases. The old PostgreSQL
run remains partial; this is not a full green result for the merged source.

S4-02 remains the next ordered ready task. Merged source profiles cover bounded
channels/routing, native memory, values/updates streams and state/history reads.
The configured root data update/recovery profile is merged in PR #92.
Replay/time travel and broader component scopes remain open.

Current S4-02 component evidence is organized by feature rather than by candidate:

| Component | Verified scope and evidence |
| --- | --- |
| Channels/routing | Bounded native channels/reducers, Command/Send; [acceptance](docs/s4-02-native-channels-acceptance.md) retains hosted repair gaps. |
| Native memory | Configured filtered/semantic memory, owned recovery, expiry/capacity and lifecycle; [acceptance](docs/s4-02-native-memory-acceptance.md) retains broader T51/T68 gates. |
| Streams | Public original-owner values/updates observation and separately opted-in native task lifecycle, opaque root-checkpoint, timestamped debug, workflow-declared custom diagnostics direct-nested-do child-update, model message text and agent tool-call source profiles. Three-level bounded loops, direct try/catch, try/catch inside loops and bounded loops inside try/catch passed hosted PostgreSQL workflows. The earlier `e553f80` workflow passed all 19 jobs, including 407 stream cases with zero skips; the 2026-11-19 local recovery follow-up passed 161 cases with zero skips. [Acceptance](docs/s4-02-native-streams-acceptance.md) retains earlier failures and broader modes/T50. |
| State/history | Bounded original-owner projected views and opaque references, including proof-verified branch/replay targets; [guide](docs/native-state.md) and [lineage evidence](docs/s4-02-native-lineage-acceptance.md). |
| State controls | Configured public root updates, attestation and recovery merged in PR #92 (`6ec11f1`); [profile guide](docs/native-state-updates.md) covers API/restart/cancellation and continuation. |
| Lineage | Root replay can also start from a verified retained initializer; root replay/branch can retain bounded completed child scopes, channel values, verified routing and attested prior state updates, including forward routes through switch, nested scopes, completed loops and non-competing Send fan-outs. Waiting targets can receive authorized updates while retaining both proof chains. Lineage targets can be replayed or branched through bounded generations, with ancestor proofs rechecked. SQLite/PostgreSQL process stops also verify descendant replay recovery and uncertain-effect handling. Required capabilities are rechecked before reservation and recovery; [lineage evidence](docs/s4-02-native-lineage-acceptance.md) records coverage and remaining qualification. |

A follow-up candidate admits at most two direct loops per protected body,
retaining the existing per-loop and nesting limits. It passes 100 focused
Windows cases, 600 frozen-image Linux stream/recovery cases and two actual ADK
admission cases, all with zero skips. All 769 Linux source inputs remain
unchanged. The later repository-wide formatting correction preserves parsed
syntax. Full repository qualification and full S4-02 remain open; see the
[stream record](docs/s4-02-native-streams-acceptance.md).

The corrected `8d791dc` source passes all 19 hosted PostgreSQL jobs, including
439 stream cases with zero skips, plus hosted security, external sandbox,
optional Framework and documentation checks. Full CI remains unqualified: its
root suite passed 6613 cases but failed the unchanged 90% coverage gate at
89.20%, and the Windows expression/admission job hit its aggregate limit.
The follow-up source `356ebb3` passes the root coverage gate, the Windows shards
and the other five workflows. Its only failed CI job is the LangGraph native
suite, which reached the 60-minute job limit at 99% with no test failure. Suites
that already run whole on both stores in the PostgreSQL workflow no longer
repeat in that job, and a CI test guards that split. That source is merged into
the current development branch.

The `langgraph.streams.messages@1.0.0` candidate reports model answer text while
a completion is running, with split credentials withheld. Source `5f7b971` passes
all six hosted workflows. See the
[stream record](docs/s4-02-native-streams-acceptance.md). The
`langgraph.streams.tools@1.0.0` candidate reports the name and status of agent
tool calls. Source `02fbf9c` passes all six hosted workflows. The
[2026-11-19 audit record](docs/validation-history/project-status-2026-11-19.md)
retains both frozen batches, failures, dependency changes and follow-up scope.

Latest public state-control source `db437d8` passes 420 combined cases and 22
separate ADK cases on each of Windows and frozen Docker/Linux, plus 841 SDK-free
core/API cases, all with zero skips and 1,278 unchanged Linux inputs. This
qualifies the configured root update/recovery source profile and public
continuation; full repository/release qualification remains separate.
The [retained chronological notes](docs/validation-history/s4-02-component-notes.md)
preserve earlier candidates and counts; the [integration record](docs/validation-history/main-integration-2026-10-25.md)
records merged heads and required checks. No task or research inventory row is
promoted by these finite components. Broader profiles, replay and time travel remain open under S4-02. The public source profile adds
explicit bootstrap/admission, bounded HTTP work, SDK cancellation draining,
stateless restart proof inspection and configuration-only examples. Its acceptance
record distinguishes the focused public profile from broader state-management work.

Replay/branch preparation is merged in PR #93 (`b363f10`): immutable declared
policies, effect acknowledgement and a selected historical root's completed
scope closure. The private SDK fork now commits that closure and native proof
atomically under a pre-reserved target lease. Frozen native source `479906c`
passes 538 combined cases per platform with zero skips and 1,288 unchanged
Linux inputs. Unchanged companion inputs at `81691b7` pass 881 SDK-free cases
and 26 actual ADK cases per platform. The [lineage acceptance record](docs/s4-02-native-lineage-acceptance.md)
retains the superseded native candidate, source comparison, corrections and
scope limits. A private common registry now records source-backed receipt
mappings and provides an explicit scoped effect gate. Frozen `6532346` passes
92 combined and 26 ADK cases on Docker/Linux; Windows has 91/92 and 25/26
passes with both PostgreSQL connection failures passing individually on retry.
All 1,290 Linux inputs remain unchanged. The current development branch adds
native proof inspection and a private root-only replay continuation; a focused
SQLite/PostgreSQL run passes 16 cases. Normal lifecycle integration, durable
target reservation/recovery, broader checkpoint/scope remapping and public replay
admission remain open. A new engine can reconstruct the private lineage binding
before ownership and continue a manually staged root target; four restart-style
SQLite/PostgreSQL cases pass for both effect policies. Normal public admission
still rejects this profile. The development branch adds atomic private target
reservation, request recovery, historical basis reconstruction and idempotent
native fork recognition; a six-case SQLite/PostgreSQL selection passes for
restart-style replay and reservation rollback. A private coordinator now passes
14 cases on SQLite/PostgreSQL, including externally terminating a worker after
reservation, admission, native fork or lineage binding. The tests do not qualify
public admission. Two additional process-kill cases interrupt a model call and
verify that its uncertain outcome faults without a second call.
No task or research row is promoted.

The current branch additionally stages a private root data branch at the last
completed task, with schema validation, source-receipt remapping and effect
policy checks. An opt-in public root-branch source profile has local HTTP and
selected process-stop evidence on SQLite and PostgreSQL. Broader profiles and
hosted qualification remain open. See the [operator guide](docs/native-state-branch.md)
and [lineage record](docs/s4-02-native-lineage-acceptance.md#public-root-branch-source-profile--2026-11-02).

S4-03 has bounded literal set/do/raise, try/catch, fork, jq `set` expression, `switch` and `for` execution, plus
task and workflow data flow, data schemas (inline or from documents that the host passes), core's runtime variables, retries, timeouts, named definitions and functions, with 411 shared
success/fault cases. They pass the hosted comparison at `f6da5e1`. The `llm` and `agent` calls run with a
model and tools supplied by the host and match 124 shared cases, also in hosted CI at `f6da5e1`. A fork branch that
fails, ends the workflow or wins a race stops the others, and the host can observe native value, update, task, message and tool events; both match Python
on shared cases, also in hosted CI at `f6da5e1`, like all shared cases below. HTTP calls to hosts that the host allows match 87 shared cases; under the same limits OpenAPI calls match 225, MCP calls over HTTP 290 and A2A calls 441. `run: workflow` starts workflows that the host passes and matches 103 shared cases. `emit` publishes through a function of the host and matches 147 shared cases. `wait` pauses within the running process and matches 91. The host can keep a run in a SQLite file and continue it after a crash without repeating a call, also in hosted CI at `a023183`. `listen` takes events that the host gives to that file and matches 185 shared cases, also in hosted CI at `7f14021`. `runSchedule` follows a workflow's `schedule` in such a file; 144 shared cases compare its cron times. `evaluate.mode` can be `strict` or `loose`, with 120 shared cases. A workflow can declare custom stream events of its own, with 25 shared runs. An agent can remember entries of one owner in such a file of their own, with 39 shared cases, and call MCP, A2A and OpenAPI tools that the host configures, with 21 more. The host receives the public identity of each run, with core's fingerprint of the workflow, in 24 shared cases, and core's common lifecycle events, in 25. Runs, schedules and events belong to an owner that the host authenticates. Other durable services, the built-in knowledge tool, other protocol calls, and full engine behavior remain missing. S4-04 has a new 13-case actual native outcome comparison with
source/SDK/runtime/fixture/schema checks; its finite hosted comparison passes
at `5310f5a`. Broader CTK/proposed/schema coverage remains unverified. These
later candidates do not qualify the integration
for release or change any research row into a shipped capability.

After the progress audit, development uses one active feature, focused local
checks and one full qualification per locally green batch. Runtime source must
remain frozen during recovery validation. Update task records immediately after
qualification; keep supporting-tool work bounded. Automatic CI remains off by
default, and running/failed checks do not establish task deferral.

The encoded-reference follow-up fixes URI decoding in OpenAPI/pure AsyncAPI and
rejects an unsupported Windows LangGraph/PostgreSQL loop before starting engine
services. Common checks pass 309 tests; both principal engines pass the four new
Windows SQLite/PostgreSQL witnesses with the supported loop configuration.
The first Linux candidate passes 74 OpenAPI call/process cases per engine and
seven additional LangGraph adapter checks; the final LangGraph lookup correction
passes 57 call/adapter checks. Both final images pass packaged and sandbox scripts.
Docker build caching now retains model assets across source edits. See the
[current scope and evidence](docs/s3-03-operation-adapters-acceptance.md#encoded-reference-and-host-admission-follow-up--2026-10-25).

The earlier Docker batch passed 663 checks per principal engine, 77 return/receipt
checks per engine, four PostgreSQL tool/resume integrations per engine, and all
packaged/restricted-sandbox scripts. Its native OpenAPI/gRPC grid ran all 114
SQLite/PostgreSQL cases per engine. Windows background recovery passed 13 checks
per engine; the common PostgreSQL selection passed 195 and the four Windows-only
IPC controls passed. Scope, intentional skips and earlier failures are retained
in the [Docker record](docs/s3-03-operation-adapters-acceptance.md#docker-and-postgresql-follow-up--2026-10-25).

The earlier full local batch (5,004 passed, 3,206 skipped, 90.54% coverage) predates
subsequent fixes. See its [validation record](docs/validation-history/pending-batch-results.md#corrected-working-tree-batch--local-validation-before-hosted-requalification).
S3-02's finite profile remains verified at `3b6b329`; S3-01 at `af4acd6`.
Those accepted scopes exclude full protocol/proposed-test and independent
JavaScript conformance.

| Work | Current state | Acceptance record |
| --- | --- | --- |
| S2-05 | Finite embedded event profile verified at `58de90e`; current-source regression qualification remains open. | [Event acceptance](docs/s2-05-event-acceptance.md), [regression evidence](docs/validation-history/pending-batch-results.md#event-backend-admission-order-follow-up-at-9d4d3ec) |
| S2-07 / S2-08 | Verified CH01-CH10 / LC01-LC08 at 6b23e5d / 96ce610. | [Children](docs/s2-07-child-workflow-acceptance.md), [lifecycle](docs/s2-08-lifecycle-acceptance.md) |
| S2-09 | Finite VM01-VM08 continuation/recovery policy verified at PR head 9578459; A086/T44 in-place mapping remains unsupported. | [Version recovery](docs/s2-09-version-recovery-acceptance.md) |
| S3-01 | Finite Python MCP01-MCP08 profile verified at exact source `af4acd6`; full MCP/JS and proposed-test scope remains separate. | [MCP acceptance](docs/s3-01-mcp-acceptance.md), [exact-source results](docs/validation-history/pending-batch-results.md#exact-source-qualification-af4acd6) |
| S3-02 | Finite Python A2A profile verified at exact source `3b6b329`; all six hosted workflows passed. Durable Task/receipt expiry, push, delegated identity, JavaScript and full proposed criteria remain outside this qualification. | [A2A acceptance](docs/s3-02-a2a-acceptance.md), [exact-source results](docs/validation-history/pending-batch-results.md#exact-source-qualification-3b6b329) |
| S3-03 | Finite operation/background profile verified at `f66cd23`; deployment opt-in stays disabled by default. | [Operation adapters](docs/s3-03-operation-adapters-acceptance.md#exact-source-qualification-f66cd23), [qualification](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-f66cd23) |
| S3-04 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/s3-04-executable-source-acceptance.md#exact-source-qualification-d72781f) |
| S3-05 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/s3-05-protected-approval-acceptance.md#exact-source-qualification-d72781f) |
| S3-06 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/s3-06-identity-security-acceptance.md#exact-source-qualification-d72781f) |
| S3-07 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/s3-07-agent-pattern-acceptance.md#exact-source-qualification-d72781f) |
| S3-08 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/s3-08-selected-adapter-acceptance.md#exact-source-qualification-d72781f) |
| S4-01 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/s4-01-native-extension-acceptance.md#exact-source-qualification-d72781f) |
| S4-02 | Bounded channels/reducers, Command/Send and configured filtered/semantic memory have finite native/store evidence. Broader memory, streams, state updates, replay and time travel remain open. | [Native scope](docs/s4-02-native-channels-acceptance.md), [memory qualification](docs/s4-02-native-memory-acceptance.md#semantic-workflow-profile--2026-10-26) |
| S4-03 | TypeScript admission and literal set/do/raise/try-catch/fork, jq `set` expression, `switch`, `for` and data-flow (`if`, `input.from`, `output.as`, `export.as`, data schemas) execution, core's runtime variables, `catch` conditions, retries, timeouts, named definitions and functions, and the `llm` and `agent` calls with a host-supplied model and tools and the `http`, `openapi`, `mcp` and `a2a` calls to allowed hosts and `run: workflow` for workflows that the host passes and `emit` through a function of the host and `wait` within the process and `listen` and `schedule` in stored runs are implemented, the host can keep a run in a SQLite file and continue it, and the host can observe native value, update, task and message events. The host receives the public identity of each run, with core's fingerprint of the workflow, and core's common lifecycle events or those of the specification. Runs, schedules and events belong to an owner that the host authenticates. Other durable services, other calls and independent engine parity remain open. | [JavaScript execution scope](docs/s4-03-javascript-execution-acceptance.md) |
| S4-04 | Thirteen actual native literal outcomes match locally. 250 of 443 proposed tests are executed on ADK, LangGraph Python and JavaScript, none verified, and the others are unmapped; 741 of 774 schema rows are executed with Python and agree on the JavaScript validator, 730 of them also in whole workflows, none verified, and the other 33 have specific recorded reasons; full conformance remains open. | [Literal comparison](docs/s4-04-literal-parity-acceptance.md), [coverage bridge](resources/compatibility/README.md) |
| S4-05 | Finite bounded history/tracing/metrics/provenance profile verified at `f66cd23`; incoming propagation, durable spans and vendor exporters remain excluded. | [Observability acceptance](docs/s4-05-observability-acceptance.md#exact-source-qualification-f66cd23) |
| S4-06 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/benchmarks.md#exact-source-qualification-d72781f) |
| S4-07 | Finite source/version/release-manifest and rollback-policy gates verified at `f66cd23`; automatic CI/release remain opt-in. Actual publication and rollback were not performed. | [Release gate acceptance](docs/s4-07-release-gates-acceptance.md#exact-source-qualification-f66cd23) |
| S4-08 | Verified finite profile at `d72781f`; broader full-feature/proposed and independent JS scope stays separately tracked. | [Acceptance](docs/s4-08-compatibility-decision.md#exact-source-qualification-d72781f) |

Historical source outcomes, full commands, hashes and correction details are
retained in the [validation history](docs/validation-history/pending-batch-results.md).
Partial results never close an unchecked task or inventory row.

Continue ready work in parallel, complete a coherent source batch before testing it, and push validated feature work. Running checks and failures with an actionable fix remain active. Only a repeated blocker with no next step moves the original unchecked task to the final deferred section, with full evidence and resume conditions. See [TODO.md](TODO.md) for the complete ordered scope, [documentation guide](docs/README.md) for topic navigation, and [earlier delivery checkpoints](docs/validation-history/backlog-delivery-2026-10-13.md) for retained history.

## Historical project baseline — 2026-09-24

Historical released baseline; current unfinished roadmap work is summarized above.

`v0.1.0` is the previous formal release. `v0.2.0` is the current formal
release for the principal-bound A2A task-access work. It was published from
verified commit `5d1bce6309654c3ada632483fbae71d0404cc33d`. The readiness
foundation is complete; stronger Agent Framework support and external event
integration are optional future tracks, not blockers for the current
open-source core.

The bounded inbound A2A profile is complete end to end: common Task projection with get/cancel, deployment-declared skills, per-principal authorization (`a2a.authorization`), principal-bound authenticated task access, waiting→`input-required` mapping, protocol-native `returnImmediately` async behavior, resuming sends over the common resume contract, and bounded streaming/resubscription (`SendStreamingMessage`/`SubscribeToTask`) translating common lifecycle events into official status/artifact frames. Shared security profiles are wired across all inbound/outbound adapters and every temporary credential field is removed. The deployment-controlled `traffic_policy` model is implemented with global token-bucket/concurrency limits plus endpoint-prefix and authenticated-principal scopes. External interoperability/conformance evidence is complete for all advertised baselines.

No broad A2A, MCP, OpenAPI, CloudEvents, Open Workflow, OpenShift, or multi-engine conformance claim is made beyond the exact tested capability/profile boundaries.

## Architecture

Core owns the public OWS 1.0.3 contract and common services; principal adapters retain native checkpoints. Deployment-selected executable operations use SandboxManager. Detailed accepted decisions and historical validations remain in [the evidence archive](docs/validation-history/project-implementation-evidence.md).

### Dependency audit correction — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#dependency-audit-correction--2026-10-11-verified).

### S2-04 retry, timeout and exception work — 2026-10-12 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s2-04-retry-timeout-and-exception-work--2026-10-12-verified).
Current-source note: Windows timer run `38632792174` failed the duration-bound
retry assertion on both engines (`workflow_execution_error` instead of
`model_error`). Complete local retry selections passed on both engines; the
assertion now captures the error and timing evidence for hosted requalification.
The 2026-10-20 PostgreSQL ADK native-recovery lane exposed the same expected
output mismatch after 357 passes. The fixture's three-second logical budget
was also an actual per-attempt wall-clock timeout, too short for durable ADK/
PostgreSQL overhead. The current correction scales the logical duration and
delay by 100 while preserving the exact retry-boundary ratio; the focused ADK
SQLite selection passes locally. Hosted PostgreSQL and Windows requalification
is pending. The exact-source Windows native lifecycle/receiver job was then
cancelled at its 20-minute job timeout while running the expanded recovery
selector. The same selector had taken 19m45s previously; its CI cap is now
30 minutes with a selector guard, and exact-source requalification is pending.

### S2-06 durable timer and schedule work — 2026-10-13 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s2-06-durable-timer-and-schedule-work--2026-10-13-verified).

### S2-05 embedded event work — 2026-10-12 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s2-05-embedded-event-work--2026-10-12-verified).

### S2-03 checkpoint recovery — 2026-10-12 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s2-03-checkpoint-recovery--2026-10-12-verified).

### S2-02 competitive fork decisions — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s2-02-competitive-fork-decisions--2026-10-11-verified).

### S2-01 ordered fork results — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s2-01-ordered-fork-results--2026-10-11-verified).

### S1-08 current implementation audit — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s1-08-current-implementation-audit--2026-10-11-verified).

### S1-07 reusable definitions and resource identity — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s1-07-reusable-definitions-and-resource-identity--2026-10-11-verified).

### S1-06 embedded/bootstrap defaults — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s1-06-embeddedbootstrap-defaults--2026-10-11-verified).

### S1-05 native task execution — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s1-05-native-task-execution--2026-10-11-verified).

### Stage 1 admission work — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#stage-1-admission-work--2026-10-11-verified).

### S1-02 expression work — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s1-02-expression-work--2026-10-11-verified).

### S1-03 data-flow work — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s1-03-data-flow-work--2026-10-11-verified).

### S1-04 control-flow work — 2026-10-11 (verified)

[Recorded acceptance, revisions and limitations](docs/validation-history/project-implementation-evidence.md#s1-04-control-flow-work--2026-10-11-verified).

## Formal Release v0.1.0 — 2026-08-28

Release commit:

```text
c47cb86
```

Release workflow:

```text
33136714445
```

Companion acceptance for the release head:

| Workflow | Run | Result |
| --- | --- | --- |
| CI | `33136592588` | green |
| Security | `33136597832` | green |
| External Sandbox CI | `33136592592` | green |
| PostgreSQL CI | `33136592632` | green |
| Release | `33136714445` | success |

Published runtime image digests for `0.1.0`:

```text
ghcr.io/bassemzohdy/open-workflow-agent-adk
sha256:4d89ffaa88207488fec4b128e1e728282cca701f0e31330c7314c1606235cf36

ghcr.io/bassemzohdy/open-workflow-agent-langgraph
sha256:add38f52c062a01ab81c61962ab609a728e62a367818cc77bff19a6a720d2a89

docker.io/bzohdy/open-workflow-agent-adk
sha256:4d89ffaa88207488fec4b128e1e728282cca701f0e31330c7314c1606235cf36

docker.io/bzohdy/open-workflow-agent-langgraph
sha256:add38f52c062a01ab81c61962ab609a728e62a367818cc77bff19a6a720d2a89
```

Standard ADK/LangGraph images remain roughly 266 MB / 248 MB decimal after the 2026-08-27 dependency refresh and avoid the multi-gigabyte Torch/CUDA path.

## Formal Release v0.2.0 — 2026-09-12

Release commit:

```text
5d1bce6309654c3ada632483fbae71d0404cc33d
```

Release tag: `v0.2.0`

GitHub Release workflow: `34701171499`

GitHub Release: https://github.com/bassemZohdy/open-workflow-agent/releases/tag/v0.2.0

The release contains the principal-bound A2A task-access contract, synchronized
runtime/package metadata, and the sandbox-controller cleanup fix required by
external acceptance.

### Release evidence

| Workflow | Run | Result |
| --- | ---: | --- |
| CI (main) | `34701012803` | green |
| CI (tag) | `34701014864` | green |
| Security (tag) | `34701014868` | green |
| External Sandbox CI | `34701012783` | green |
| PostgreSQL CI | `34700667802` | green; ancestor `5a41467`, unchanged path |
| Agent Framework CI | `34700667743` | green; ancestor `5a41467`, unchanged path |
| Documentation | `34700667852` | green; ancestor `5a41467`, docs unchanged in final fix |
| Release | `34701171499` | success |

The release workflow passed dependency/image scanning, OCI SBOM generation,
OCI provenance generation, and GitHub build-provenance attestation for the
published images. Companion runs shown as ancestor runs covered paths that
were unchanged by the final sandbox cleanup fix; the exact release commit was
covered by the main/tag CI, security, external-sandbox, and release runs.

### Published image references

The following immutable GHCR references are the canonical release references.
The same release build and version/SHA tags were published to Docker Hub.

```text
ghcr.io/bassemzohdy/open-workflow-agent-adk@sha256:156bc95fb6df508d5c446317ff06d54f4e7dcb25adfa33bc5939cb06dbdfb714
ghcr.io/bassemzohdy/open-workflow-agent-langgraph@sha256:9691f672b2b169ffb1b7b127eea7267846f20df707be4800d5e707cd5699791d
ghcr.io/bassemzohdy/open-workflow-agent-sandbox-controller@sha256:45cc85803be5094200709b6a2ed05af4fc4034b5bf774a5d447146f5d1892001
ghcr.io/bassemzohdy/open-workflow-agent-kubernetes-sandbox-controller@sha256:9074ec5348bf4961a78c804fb70cc6b92facc89ec3c1422f30ea526ee3a16859
```

Rollback references are the previous formal release images recorded above
under `Formal Release v0.1.0`; rollback means selecting those immutable image
digests and reverting the deployment configuration to the prior contract.

## Verified main maintenance publication — 2026-09-24

Commit `95aeb02f991d35bc265467e0e4a03f05e732d9d0` contains the grouped
dependency updates and Debian runtime-image security fixes. This is a rolling
`main` image publication, not a new formal release; `v0.2.0` and its tagged
image digests above remain the current formal release.

| Workflow | Run | Result |
| --- | ---: | --- |
| CI | `35933526556` | green |
| PostgreSQL CI | `35933526627` | green |
| External Sandbox CI | `35933526511` | green |
| Release | `35933779422` | success; all four image jobs passed |

Canonical GHCR image references resolved from the published
`sha-95aeb02f991d` tags:

```text
ghcr.io/bassemzohdy/open-workflow-agent-adk@sha256:746835c1abd2fb81065ffa9fd3e3106d7dd3d3aa5e4700403a3bca283e50dbfe
ghcr.io/bassemzohdy/open-workflow-agent-langgraph@sha256:e65dacf2bfb6db12afff4de17c6fcc473b779ecf79d5e627dd40cf3d81738f20
ghcr.io/bassemzohdy/open-workflow-agent-sandbox-controller@sha256:7686bcddb2e98d1f54fae408820982b698f0421c44ed44044d4582d4b2bbd5d0
ghcr.io/bassemzohdy/open-workflow-agent-kubernetes-sandbox-controller@sha256:6666e22260845bdbacbfb2c1de8913864e8f4d9c628a95d760a4ef46e9de7e5a
```

The preceding `main` release workflow at `64dc212` failed image
vulnerability scans for the ADK, LangGraph, and Kubernetes controller images
while the Docker controller published successfully. The passing maintenance
run fixed those 13 common Debian OS findings. The publication sequencing
issue was resolved by the verified release integrity maintenance below.

## Verified release integrity maintenance — 2026-09-24

PR [#48](https://github.com/bassemZohdy/open-workflow-agent/pull/48) merged as
`8369b025657614e71cc7cb4baf2e508f3d8271b3`. This is a rolling `main`
publication, not a new formal release. `v0.2.0` remains the current formal
release.

| Workflow | Run | Result |
| --- | ---: | --- |
| CI | `35936514346` | green |
| PostgreSQL CI | `35936514236` | green at the exact commit |
| External Sandbox CI | `35936514292` | green at the exact commit |
| Release | `35936756631` | success; all eight image/platform preflight scans and all four publish jobs passed |

The Release prepare job accepted only those exact-commit companion runs. The
workflow serialized publication across source commits and verified the current
`main` head before and after the acceptance wait. It ran High/Critical OS and
library scans for all four images on both `linux/amd64` and `linux/arm64`
before any registry push. Runtime and controller publish jobs completed with
provenance attestations. The formal GitHub Release job now requires both
runtime and controller publication.

The following canonical GHCR digest references were resolved from
`sha-8369b0256576`. The same four index digests and both platform manifests
were independently verified at Docker Hub under `docker.io/bzohdy/`.

```text
ghcr.io/bassemzohdy/open-workflow-agent-adk@sha256:32bc89bfd913e1d58c6f94bcb27fa8017e38ab28ae45f9b91fe9e43774441231
ghcr.io/bassemzohdy/open-workflow-agent-langgraph@sha256:2f3c3300619fe8fea24f4bc85a0f0049b88b00be2beccbcd5270d16e1d38fe39
ghcr.io/bassemzohdy/open-workflow-agent-sandbox-controller@sha256:a01ee8d170ad9a122d9523e9c61453972fdee668641a33a2bfe7e91e90dc883a
ghcr.io/bassemzohdy/open-workflow-agent-kubernetes-sandbox-controller@sha256:46261f984bfd1652686202b55a55a5cb7f857b20060fed5f02989136ec23521e
```

The live release run proves the success path and the publication order. The
deterministic tests cover failed, missing, delayed, and ancestor-only
companion runs plus the scan dependency graph. A registry failure after
preflight can still leave some rolling tags updated. Digests remain the stable
deployment reference.

## Verified Follow-up Work — 2026-09-12 (release)

- `A2A-8` through `A2A-10`: authenticated A2A task ownership is persisted in
  common invocation metadata, enforced for get/cancel/subscribe/resume across
  JSON-RPC and HTTP+JSON, and covered by deterministic cross-principal,
  unknown-task, transport, and sanitized-error tests.
- `RELEASE-2`: exact-commit release readiness was completed for
  `5d1bce6309654c3ada632483fbae71d0404cc33d`; metadata, locks, source state,
  quality gates, engine evaluations, runtime/container acceptance, external
  sandbox, PostgreSQL, security, documentation, image, SBOM, and provenance
  evidence are recorded above.
- `RELEASE-3`: `v0.2.0` was merged to `main`, tagged, published as a GitHub
  Release, and pushed with immutable runtime/controller image references.
- `ENGINE-4`: retain the current native execution-envelope architecture for
  this release. Keep capability and documentation language narrow; do not
  introduce a task-level native compiler unless a separate product requirement
  justifies it. If that requirement appears, begin with LangGraph’s stronger
  native resume path and prove ADK parity without changing the public DSL or
  exposing the internal plan.

## Verified Kubernetes and OpenShift Sandbox Acceptance — 2026-09-12

Kubernetes real-cluster acceptance is green on kind with Kubernetes 1.37 and Calico NetworkPolicy enforcement.

Verified behavior includes end-to-end `run.container`, numeric non-root execution, timeout/cancellation cleanup, secret-safe injection, namespace-bounded controller RBAC, and default-deny workload networking.

OpenShift-specific acceptance is green on a disposable OpenShift 4.22.1 cluster provided by Red Hat OpenShift Local (CRC). The `restricted-v2` SCC injected UID `1000720000` for both the controller and sandbox workload, and the acceptance harness verified arbitrary-UID execution, restricted security contexts, namespace-scoped RBAC, default-deny cluster egress, writable `/workspace`, read-only roots, and cleanup.

The run used the published immutable images:

```text
ghcr.io/bassemzohdy/open-workflow-agent-kubernetes-sandbox-controller@sha256:428ac2d1e5aa71494100a9f41f4c22defcc47a6d1f63c0cfe1178d0776a5f1c9
ghcr.io/bassemzohdy/open-workflow-agent-sandbox-controller@sha256:cae2d897a07fd038bbfe8bd6b00a668d64b06ad34b887769b79fe881d8f1098e
```

## Bounded Lifecycle Streaming

Common lifecycle SSE is implemented at:

```text
GET /v1/events/lifecycle/stream
```

It is a bounded engine-neutral observation stream over common lifecycle CloudEvents. It is not token/output streaming and is not itself an A2A binding.

Implemented guarantees include bounded replay with `Last-Event-ID`, bounded queues/subscriber count, byte/event/lifetime limits, sanitized lifecycle payloads, and no engine-native checkpoint/stream exposure.

## Protocol Baselines

Pinned reviewed baselines are machine-readable in `resources/protocol-baselines.yaml`:

| Protocol/specification | Baseline | Current position |
| --- | --- | --- |
| Open Workflow Specification | `1.0.3` | implemented Portable Profile subset |
| A2A Protocol | release `1.0.1`, protocol `1.0` | bounded v1 SendMessage + Task get/cancel profile |
| Model Context Protocol | `2026-07-28` | bounded common client/tool profile |
| OpenAPI Specification | `3.2.0` | bounded operation adapter; no full parser/conformance claim |
| CloudEvents | `1.0.2` | bounded lifecycle events using `specversion: 1.0`; optionally those that Open Workflow defines, without `suspended` and `resumed` |
| AsyncAPI | `3.1.0` | future binding baseline; readiness plan exists; not implemented |

A deterministic root test guards baseline drift across the manifest, runtime constants, supported bounded method sets, and documentation. Protocol versions never float automatically at runtime.

### Open Workflow vs A2A method vocabulary

Open Workflow 1.0.3 defines its own A2A call method vocabulary such as `message/send`, `tasks/get`, and `tasks/cancel`. OWA preserves the official Open Workflow schema unchanged and translates those schema-defined call values inside `RuntimeServices.call_protocol()` to the official A2A v1 wire operations (`SendMessage`, `GetTask`, `CancelTask`, etc.).

Therefore:

- workflow DSL method names are not external A2A compatibility aliases;
- the external A2A JSON-RPC endpoint accepts the official v1 operation names only;
- A2A v0.3 wire aliases remain intentionally unsupported.

## Current A2A State

Source of truth for wire behavior: the official A2A Project specification/definitions at `a2a-protocol.org`.

Pinned baseline:

```text
A2A release:   1.0.1
protocol:      1.0
```

The bounded inbound A2A profile is implemented, disabled by default, and deployment-controlled.

Implemented endpoints/operations:

```text
GET  /.well-known/agent-card.json

JSON-RPC at <configured A2A path>
  SendMessage
  GetTask
  CancelTask
  SendStreamingMessage
  SubscribeToTask

HTTP+JSON
  POST <configured A2A path>/message:send
  GET  <configured A2A path>/tasks/{id}
  POST <configured A2A path>/tasks/{id}:cancel
  POST <configured A2A path>/message:stream
  POST <configured A2A path>/tasks/{id}:subscribe
```

Implemented Task model:

```text
A2A Task id        = OWA invocation_id
A2A contextId      = OWA session_id
Task state         = projection of common invocation status
Task artifacts     = sanitized common invocation output
owner_principal    = authenticated A2A creator identity (not wire-visible)
engine references  = never exposed
```

Current state mapping:

| OWA invocation | A2A Task state |
| --- | --- |
| `running` | `TASK_STATE_WORKING` |
| `waiting` | `TASK_STATE_INPUT_REQUIRED` |
| `completed` | `TASK_STATE_COMPLETED` |
| `faulted` | `TASK_STATE_FAILED` |
| `cancelled` | `TASK_STATE_CANCELED` |

Task output projection follows official v1 Part JSON shapes: text uses `text`, structured JSON uses `data`, and byte output uses base64 `raw`. Waiting/failure status messages include the Task/context identifiers and only sanitized common error information.

Official bounded Task error mappings implemented for JSON-RPC:

```text
Task not found       -32001
Task not cancelable  -32002
```

HTTP+JSON uses the matching official-style 404/400 boundary for the same conditions.

`SendMessage` follows official async semantics: blocking sends return `result.message` on completion or `result.task` when the workflow ends up waiting (`TASK_STATE_INPUT_REQUIRED`); `configuration.returnImmediately: true` starts the invocation and returns the Task projection immediately for `GetTask` polling; sends carrying `message.taskId` resume a waiting task through the common resume contract (fingerprint-verified), while unknown or non-waiting tasks are rejected with sanitized errors.

When A2A authentication is configured, each A2A-created invocation persists the
authenticated principal identity in common invocation metadata. Get, cancel,
subscribe, and resume require that same identity. Unknown and cross-principal
references use the same sanitized `task_not_found` response. Existing or
internal handles without an owner are available only in the trusted,
unauthenticated single-principal mode; owner identities are never included in
Task projections, lifecycle payloads, or engine-native state.

Streaming/resubscription (`SendStreamingMessage` over `message:stream`, `SubscribeToTask` over `tasks/{id}:subscribe`) streams official `Task`/`statusUpdate`/`artifactUpdate` frames translated from common lifecycle CloudEvents. Streams are bounded by event/byte/duration limits with fail-closed backpressure, disconnecting never cancels the invocation, and engine-native checkpoint/stream objects are never exposed.

`features.a2a` currently advertises Tasks with exactly `GetTask` and `CancelTask`, `SendStreamingMessage`/`SubscribeToTask` streaming operations, the deployment-declared skill ids, bearer authentication, and whether per-principal authorization enforcement is active; push notifications remain false.

Agent Card now advertises `securitySchemes` and `security` requirements when authentication is configured (bearer scheme), conforming to A2A v1 Agent Card specification patterns.

## A2A Deferred Scope

The released bounded inbound profile covers Task state, authorization, skills,
async semantics and streaming/resubscription. S3-02 adds workflow-to-agent and
agent-to-workflow work plus fresh peer/native/backend qualification; it remains
open until those gates pass. See the acceptance record in [TODO.md](TODO.md).

The official A2A v1 semantics are the guide: ordinary `SendMessage` blocks by default, while `returnImmediately=true` is the protocol-native non-blocking request and returns Task state for later `GetTask`/subscription. OWA will not add a custom async flag.

Push notifications remain separately deferred because they create an outbound callback trust boundary requiring allowlisting, TLS identity verification, callback authentication, SSRF protection, replay/idempotency controls, bounded retries/dead-letter handling, and secret-safe observability.

Delegated-user identity, token exchange, and consent remain deployment/identity-platform concerns and do not block Task support.

Interoperability evidence is now provided through capability-accuracy tests, A2A v1 spec conformance tests, security scheme advertisement, and multi-operation consistency tests.

## Security Architecture State

Framework-neutral security primitives are now implemented and deterministically tested for:

```text
bearer
api_key
oauth2_client_credentials
mtls
```

Implemented security groundwork:

- named profile model with discriminated profile types;
- secrets represented as deployment environment references, not inline values;
- secret resolution only at use time;
- validation errors hide rejected input values to prevent accidental secret echo;
- OAuth2 client-credential token endpoint requires HTTPS;
- principal/identity, roles, scopes, actions, resources, and audience remain distinct;
- deterministic authorization policy evaluation exists in core;
- `RuntimeConfig.security.profiles` is a strict-parsed section of the main runtime configuration, with `OWA__SECURITY__...` overrides;
- A2A inbound bearer authentication resolves a named `bearer` security profile (`a2a.security_profile`), replacing the temporary `auth_token` field; `RuntimeConfig` rejects unknown or non-bearer profile references at startup; a missing deployment secret at request time fails closed (401), not a crash;
- the approvals operator check (`approvals.operator_security_profile`), external-catalog authentication (`authentication.security_profile`), per-tool authentication (`tools[].security_profile`), and workflow-initiated outbound protocol calls (`protocols.security_profile`) all resolve named `bearer`/`api_key` profiles fail-closed at call time;
- A2A per-principal authorization (`a2a.authorization`) enforces explicit allow rules — `message.send` on `skill:<id>` (or `skill:workflow` for the implicit skill), `tasks.get`/`tasks.cancel` on the `tasks` collection — against the authenticated profile principal; first matching rule allows, no match returns a sanitized 403, and a policy declared without a security profile is rejected at startup. Object-level task access then requires the persisted `owner_principal`; cross-principal and ownerless references on authenticated endpoints return the same sanitized task-not-found response;
- every temporary credential field is removed (`a2a.auth_token`, `approvals.operator_token`, external-catalog `bearer_token_env`/`basic_*_env`, ambient `OWA_BEARER_TOKEN_ENV`/`OWA_BASIC_*` protocol-client variables); credentials resolve exclusively through named profiles;
- secret-safety verification tests assert the resolved token value never appears on Agent Cards, capability documents, A2A Task projections, protocol error bodies, or configuration validation errors.

Still active:

- broader identity-platform integration remains outside OWA; OAuth2 client-credentials and mTLS profile types are wired to the outbound protocol adapter and covered by core tests.

OWA does not become an identity provider. OAuth2/OIDC federation, delegated-user token exchange, and consent remain external identity-platform responsibilities.

Traffic/rate/concurrency policy remains a separate deployment concern from authentication/authorization.

## Traffic Policy State

The deployment-controlled `traffic_policy` model is implemented:

```text
TrafficPolicyConfig
  enabled: bool = false
  rate_limit: RateLimitConfig (token bucket, requests_per_second + burst)
  concurrency_limit: ConcurrencyLimitConfig (max_concurrent)
  endpoint_limits: list[TrafficEndpointLimitConfig] (longest path-prefix scope)
  principal_limits: list[TrafficPrincipalLimitConfig] (authenticated identity scopes)
```

Implemented behavior:

- token bucket rate limiting with configurable requests-per-second and burst capacity;
- concurrent request limiting with configurable max concurrent requests;
- additional longest-matching endpoint-prefix limits and authenticated-principal limits;
- static bearer/API-key profile identities, including the bounded A2A profile, are attached to the request scope before traffic admission;
- 429 responses with structured error codes (`rate_limit_exceeded`, `concurrency_limit_exceeded`);
- ASGI middleware applied only when `traffic_policy.enabled=true`;
- capability advertisement at `/v1/capabilities` under `features.trafficPolicy`;
- full configuration via YAML or `OWA__TRAFFIC_POLICY__*` environment overrides.

Traffic policy is intentionally separate from security profiles — authentication/authorization profiles must not own traffic management.

## Persistence and State Boundaries

The runtime preserves distinct lifecycles for knowledge, memory, session, common invocation metadata, approvals, schedules, sandbox executions, and engine-native checkpoints/state.

SQLite remains the reference datasource. PostgreSQL common stores and ADK/LangGraph native PostgreSQL adapters are implemented with isolated namespaces. Engine-native checkpoint state is never exposed as a public resume or A2A Task contract.

## Verified Follow-up Work — 2026-09-11

The following backlog items are implemented and verified in the current worktree:

- `SECURITY-8`: security response headers are configurable under `server.security_headers`; HSTS is emitted only for HTTPS ASGI requests.
- `DEPS-1`: `numpy` and `pypdf` are optional knowledge dependencies in both root and standalone-core package metadata, with deferred imports.
- `FIX-1`: the default FastEmbed provider is lazy with respect to optional NumPy, so minimal/core-only and isolated engine environments can construct `RuntimeServices`; knowledge operations fail with a bounded error when the extra is absent.
- `FIX-2`: knowledge manifest reuse checks include file hash, parser identity, chunking identity, and embedding identity, so parser/chunking changes trigger deterministic re-indexing.
- `SEC-1` and `SEC-2`: deployment-owned authentication and operation/idempotency headers override workflow/tool payload values; protocol endpoints reject embedded credentials; A2A public-base URLs reject malformed ports, credentials, queries, and fragments; protocol allowlist host matching is normalized.
- `VALIDATE-1`: non-positive protocol timeouts are rejected before request dispatch.
- `DEPS-4`: built-in `agent:1.0.0` and `llm:1.0.0` catalog manifests declare valid input/output JSON Schemas.
- `DOCS-6` and `DOCS-8`: contributor architecture and bounded A2A streaming documentation are current.
- `K8S-3`: runtime-namespace default-deny NetworkPolicy is provided and covered by manifest tests.
- `DEPLOY-2`: the protected release workflow publishes runtime and sandbox-controller images for `linux/amd64` and `linux/arm64`, with a workflow regression test.
- `DEPLOY-1`: the Kubernetes/OpenShift controller leaves the workload UID unset for `platform=openshift` so restricted SCC can inject the project UID range, while retaining the fixed non-root UID for vanilla Kubernetes. The disposable OpenShift 4.22.1 acceptance harness passed with SCC assignment, arbitrary-UID execution, security context, RBAC, network denial, workspace writes, and cleanup verified.
- `OBS-1`: `/metrics` exposes bounded Prometheus text metrics for workflow lifecycle, task and sandbox events, HTTP/A2A traffic, traffic policy, scheduler jobs, and pending approvals.
- `DEPS-3`: strict mypy checks cover core, ADK, LangGraph, and optional Agent Framework adapter packages, with native SDK boundaries explicitly isolated.
- `DOCS-1` through `DOCS-4`: the API guide now documents memory tools, scheduling, approvals, generic events, lifecycle snapshots, and bounded SSE replay.
- `DOCS-5`: the default-profile OpenAPI schema is versioned at `docs/openapi.json` and compared against the generated FastAPI schema in CI tests.
- `DOCS-7`: custom catalog function authoring, manifest layout, protocol boundaries, trust policy, and verification are documented in `docs/custom-catalog-functions.md`.
- `DOCS-9`: deployment configuration recipes cover A2A, security profiles, traffic policy, sandbox backends, protocol tools, and PostgreSQL persistence.
- `DOCS-1` follow-up: the architecture and engine README wording now describes the internal sandbox as a controlled child-process boundary and the production adapters as native execution envelopes; task-level native compilation is not claimed.
- `CI-1a`: documentation-only changes have a lightweight Markdown relative-link workflow, while the full code/test workflow remains path-scoped.
- `RELEASE-1` progress: the restricted Docker sandbox controller removes its unused Docker Compose and Buildx CLI plugins before image scanning; a focused regression test guards the release-image hardening.
- `TEST-2`: dependency-free benchmark harness reports compilation latency, sequential invocation latency, and concurrent throughput as JSON.
- `TEST-3`: core coverage is enforced at 90%; the full locked root suite currently reports 652 passed, 11 skipped, and 90.41% exact coverage, with expanded deterministic tests across protocol, catalog, storage, knowledge, lifecycle, sandbox, API-boundary, scheduling, tool, and server paths.
- `OPS-1`: knowledge watch failures retain safe bounded status, keep the watcher alive for retry, emit safe warning metadata, and surface degraded readiness.
- `OPS-2`: `docs/release-readiness.md` defines exact-commit, dependency, runtime acceptance, supply-chain, publication, and exception sign-off gates.
- `TEST-4`: Linux/WSL-compatible mutmut coverage targets the framework-neutral traffic-policy middleware with 13 direct tests; the current 316-mutant baseline kills 272 mutants, records 22 survivors, 18 timeouts, and 4 mutants without test association for future test-strengthening work.
- `TEST-5`: deterministic 100-request async stress coverage verifies traffic-policy concurrency bounds and burst admission without external services.
- `TEST-1`: the portable CTK subset covers 26 feature files, 48 scenarios, and 96 deterministic executions across both available engines, including pinned upstream data-flow filtering, HTTP and OpenAPI content/response output projections, caught and uncaught protocol errors, alongside successful and failing HTTP, MCP, A2A, OpenAPI, event, catalog-call, registered child-workflow `run`, input rejection, conditional, `for` output, task-schema, `listen` read-mode, flow, policy, transform, validation, nested-input, sequence, and retry scenarios over shared common services; broader upstream CTK coverage and full conformance remain explicitly deferred.
- `K8S-2`: optional Kubernetes Ingress and Gateway API `HTTPRoute` templates target the reference runtime Service; deployment-owned host, TLS, ingress-class, and Gateway-parent values remain explicit placeholders.
- `K8S-4`: optional Prometheus Operator `ServiceMonitor` and `PrometheusRule` templates scrape `/metrics` and alert on HTTP error rate, p95 latency, and sandbox failures; CRD fields are covered by targeted manifest tests.
- `K8S-1`: reusable Helm chart under `deploy/helm/open-workflow-agent` packages the runtime Deployment, Service, PVC, default-deny network policy, and opt-in edge/monitoring integrations; `helm lint` and rendered integration tests pass.
- `ARCH-3`: traffic policy supports additional longest-matching endpoint-prefix and authenticated-principal rate/concurrency scopes, with static HTTP/A2A security profile identities propagated before admission and capability/configuration/enforcement tests.

## Verified Follow-up Work — 2026-09-12

- `TEST-1`: the portable CTK subset expanded to 26 feature files and 48
  scenarios, with `uv run pytest tests/ctk -q` passing 96 deterministic
  ADK/LangGraph executions. The new repository-owned fixtures cover
  conditional branches, `for` output accumulation, task schemas, and `listen`
  read modes; full Open Workflow conformance remains explicitly deferred.
- `ENGINE-2`: `benchmarks/engines.py` records engine compile latency,
  sequential latency, concurrent throughput, native checkpoint growth, and
  interruption/resume side-effect replay as JSON. The locked engine CI matrix
  runs the probe and uploads its evidence separately from the common-runtime
  benchmark. Native ADK and LangGraph probes pass locally.
- `ENGINE-3`: ADK resume behavior is explicitly documented and named
  `replay_with_stable_operation_ids`. Interruption/resume tests and the engine
  probe verify that replayed side effects reuse the common operation id; callers
  remain responsible for durable idempotency.
- Lifecycle cancellation now drains child waits and operation tasks before
  returning, preventing leaked post-cancellation work from touching closed
  persistence resources.

The relevant core tests, package builds, lock checks, repository-wide Ruff,
formatting, and mypy checks passed. The full locked root suite passes with 652
passed, 11 skipped, and 90.41% exact coverage. The locked ADK and LangGraph
matrices each pass with 180 tests; the optional Agent Framework matrix passes
with 258 tests. Native ADK and LangGraph benchmark probes both pass and report
non-zero native checkpoint growth plus stable operation ids across replay. The
documentation relative-link validator also passes.

## Readiness Foundations — 2026-09-13

Two documentation-only readiness plans apply safe practices without changing
the current public capability claims:

- The [Agent Framework production-readiness plan](docs/agent-framework-production-readiness.md)
  defines package isolation, common-plan boundaries, checkpoint security,
  stable executor identity, native resume evidence, acceptance, and release
  gates. Agent Framework remains an optional community adapter; no production
  image or support commitment is required for the current open-source core.
- The [event integration readiness plan](docs/event-integration-readiness.md)
  defines the transport-neutral CloudEvents baseline, event identity and
  schema rules, idempotency, replay, backpressure, security, and the
  requirements for selecting a concrete transport before any future AsyncAPI
  adoption. The current process-local event baseline is sufficient for the
  current core scope.

No runtime, public DSL, capability, or persistence contract changed as part of
these readiness foundations.

## Current Backlog State

See the [current backlog delivery mode](#current-backlog-delivery-mode)
and the ordered [TODO.md](TODO.md). Failed validation does not advance completion;
no task currently satisfies the stuck-task deferral rule.

## Canonical repository consolidation — 2026-10-11

This repository is the selected implementation home. All 284 tracked files of
the public standalone ADK predecessor are preserved as frozen Apache references;
selected fixtures are adapted for canonical contract verification. Independent
assistant/pipeline recipes and an eight-family catalog preserve useful patterns
without copying unlicensed source. All 109 Apache files of `specs-agent-platform`
are now imported as references after the user authorized the explained
private-to-public transfer. The origin remains private. GitHub metadata now
confirms all three named predecessors are archived; MIG-02 source-preservation
checks pass. The full tracker records 658 features, 443
proposed tests and 774 schema constraints. This is source consolidation and gap
tracking, not completed native lowering or full OWS/LangGraph conformance.

Local consolidation validation passed: 679 root tests passed, 8 skipped, with
90.47% core coverage; the 16 added fixture/tracker checks passed. Repository Ruff,
formatting, strict mypy and Markdown links passed. These selected fixture runs
use canonical ADK/LangGraph adapters in the root environment, not proof of new
native compiler behavior or JS parity. Remote CI remains a publication gate.

## Deferred product scope (not blocked backlog tasks)

These are product-scope exclusions, not tasks deferred under the blocked-task
rule. Blocked backlog entries, if any, are listed at the end of [TODO.md](TODO.md).

- A2A push notifications.
- Broad/full A2A conformance beyond the separately accepted bounded profiles.
- Multi-tenancy.
- Delegated-user identity/token exchange/consent inside OWA.

## Verification Rules

A capability is considered shipped only when applicable deterministic tests and required acceptance gates are green.

Core must remain framework-neutral. Shared contract tests are the portability proof.

Protocol baseline changes are compatibility/security changes and must not be treated as ordinary dependency bumps.

## Key Commands

```text
uv sync --locked --extra knowledge
uv run ruff format --check core engines tests
uv run ruff check .
uv run mypy --package open_workflow_agent --package open_workflow_agent_adk --package open_workflow_agent_langgraph --package open_workflow_agent_agent_framework
uv run --locked pytest -q --cov=core/src/open_workflow_agent --cov-fail-under=90 --cov-precision=2
uv build
uv build --directory core
uv run --directory engines/adk --locked --extra native --extra knowledge --with pytest --with pytest-asyncio pytest ../../tests/adk ../../tests/contract ../../tests/ctk -q
uv run --directory engines/langgraph --locked --extra sqlite --extra knowledge --with pytest --with pytest-asyncio pytest ../../tests/langgraph ../../tests/contract ../../tests/ctk -q
uv run --directory engines/agent-framework --locked --extra native --extra knowledge --with pytest --with pytest-asyncio pytest ../../tests/agent_framework ../../tests/contract ../../tests/ctk -q
```

The CI source-integrity gate caught three ignored predecessor reference files missing from the initial PR. Those exact source bytes are now explicitly tracked; the gate remains enforced. MIG-01 transfer/license disposition is complete: both imported sources retain Apache attribution, and unlicensed generic source stays at origin. No active compiler, checkpoint service or unsafe approval implementation is introduced by the frozen reference import.

## Current S2-09 and S3-02 implementation notes

S2-09's finite original-definition continuation and bounded recovery policy is
verified; successful in-place version mapping and full native history remain
unsupported. Its S2-09/S3-01 prerequisites were met before the finite S3-02
Python A2A profile qualified at exact source `3b6b329`. See the [S2-09 record](docs/s2-09-version-recovery-acceptance.md),
[A2A record](docs/s3-02-a2a-acceptance.md), status table above and
[validation history](docs/validation-history/pending-batch-results.md).
