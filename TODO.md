# Open Workflow Agent — implementation gaps

`open-workflow-agent` is the main repository. Open decisions are in the [handoff](HANDOFF.md). Implement these stages in order, with the blocked-task exception below; keep every gap tracked from day one. Existing shipped behavior is recorded in [PROJECT.md](PROJECT.md), not assumed missing or conformant here.

If repeated attempts leave a task stuck with no actionable next step, move its
original unchecked entry to **Deferred tasks** at the end of this backlog and
continue the next ready task. Preserve its ID, full scope and verified progress.
Each deferral must describe the blocker and evidence, unsuccessful attempts,
remaining implementation and required validations, dependency impact, and the
condition and next action for resuming it. Keep `PROJECT.md` and the feature
tracker consistent. Deferral does not imply completion or relax dependency,
security, portability or capability acceptance gates. Running validations and
actionable failures remain active work.

The [full tracker](resources/compatibility/feature-tracker.json) preserves **658 features, 443 proposed tests and 774 schema constraints**, with Python/JS status and links to tasks below. The corrected consolidated local batch passed 5,004 tests, skipped 3,206 and reported 90.54% core coverage; formatting, Ruff, strict mypy, Markdown links, six lock checks, root/core wheel and source builds, Node tests and production audit passed. This is local evidence only: exact-source hosted CI, PostgreSQL and other skipped native/backend gates remain open, and no task is complete from this batch. See the [corrected batch record](docs/validation-history/pending-batch-results.md#corrected-working-tree-batch--local-validation-before-hosted-requalification). The [migration record](docs/agent-runtime-consolidation.md) distinguishes imported reference material from active code.

Rules: reuse native LangGraph graphs/tasks/checkpoints; start in one container with embedded storage; make external services optional configuration; put task/workflow behavior in workflow YAML/JSON and environment preparation in bootstrap configuration. Versioned native features use custom metadata extensions and explicit capability checks.

Effort: **S** small, **M** medium, **L** substantial. These are relative sizes, not time estimates.

## Status — 2027-01-02

Every entry below was compared with `main` at `ee88944`. **31 of 37 tasks are verified, 6 are open, none is deferred.**

- **Verified:** for all 31, the commits named as evidence belong to a pull request that is merged into `main`, or the linked record exists
  on `main`. No checked task was found unfinished.
- **Open and ready:** S4-02, S4-03 and S4-04. None of them is already done. The [handoff](HANDOFF.md) lists the decisions of the owner that
  S4-03 and a part of S4-04 wait for.
- **Conditional:** S4-09, S4-10 and S4-11 wait for a concrete user or requirement.

All six hosted workflows passed at `ee88944`: [CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53259385258), [PostgreSQL](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53259387677),
[external sandbox](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53259389730), [Agent Framework](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53259392101),
[docs](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53259394306) and [security](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53259396295).
The root suite passed 7,704 tests with 90.43% coverage, the JavaScript engine 3,302, and the native streams on SQLite and PostgreSQL 549.
This does not complete a task.

Release 0.3.0 is prepared and merged with PR #167, but not published. It waits for the tag `v0.3.0`; see [PROJECT.md](PROJECT.md).

## Current plan — 2027-01-01

Maintenance first, then S4-02. An item is checked only after its tests passed.

- [x] **M1** — Update google-adk from 2.7.1 to 2.17.1 and run the ADK, contract and PostgreSQL tests again.
- [x] **M2** — Update PyYAML, FastAPI, LiteLLM, Psycopg, NumPy, `@langchain/langgraph` and `@langchain/core`.
- [x] **M3** — Give `core/pyproject.toml` the same versions as the root package.
- [x] **M4** — Review `mcp` 2.3.0 to 2.4.1. Held on purpose: the client accepts only its reviewed version.
- [x] **M5** — Review `a2a-sdk` 1.2.2 to 1.4.1, held for the same reason.
- [x] **M6** — Review `grpcio` 1.84.0 to 1.86.1, held for the same reason.
- [ ] Then continue [S4-02](#stage-4--advanced-features-and-full-verification). Its last stream mode, `tools`, passed all six hosted workflows at `02fbf9c`. The
  rest of T50 is open.
- [x] **X1** — Run [`use.extensions`](docs/task-extensions.md), tasks before and after others, on ADK, LangGraph and JavaScript. Passed all six hosted workflows at `612a3b0`.
- [x] **X2** — Run [functions of a catalog](docs/s4-03-javascript-execution-acceptance.md#functions-of-a-catalog) in the JavaScript engine, as Python does. Passed all six hosted workflows at `612a3b0`.

The runs of X1 and X2 at `612a3b0`: [CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155885677), [PostgreSQL](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155887760), [external sandbox](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155889768), [Agent Framework](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155891941), [docs](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155894101) and [security](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53155896241).

X1, X2 and the `tools` stream mode were merged with PR #164, and M1 to M6 with PR #163. For M1 to M6, all six hosted workflows passed at `0e45338`: [CI](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53089409758),
[PostgreSQL](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53089411632), [external sandbox](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53089413723),
[Agent Framework](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53089415589), [docs](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53089417324) and
[security](https://github.com/bassemZohdy/open-workflow-agent/actions/runs/53089419409).

This repository may become the one agent runtime that micro-agents and open-simple-agent merge into. A separate plan for
that merge is being written. The merge is not part of this plan and does not start here.

## Historical verified prerequisites — 2026-10-14

Development automation update (2026-10-25): validation is manual by default and
publication separately opt-in. This does not waive acceptance gates; S4-07
later qualifies its finite profile at `f66cd23`. See the [cleanup review](docs/development-cleanup-2026-10-25.md) for the
remaining gaps; S4-02 is now the next ordered open task.

This dated snapshot records the accepted prerequisites for the active S3-02
work; [PROJECT.md](PROJECT.md) is the current source for backlog counts and
delivery status. S2-09's finite VM01-VM08 continuation/recovery policy remains
verified at PR head `9578459`. S3-01's finite Python MCP01-MCP08 profile is verified at
exact source `af4acd61c200787fb68248b2d180ba69efb8c837`; all six hosted
workflows passed. The root suite passed 4,569 tests, skipped 2,950 and reached
90.04% coverage; the Windows operation-recovery and timer suites passed 962/454
and 718/769 tests respectively. PostgreSQL passed all ten jobs. See the [complete
qualification record](docs/validation-history/pending-batch-results.md#exact-source-qualification--af4acd6)
and the [S3-01 finite acceptance gates](docs/s3-01-mcp-acceptance.md).

JavaScript, full MCP protocol coverage (including A145), proposed T29/T30/T31
criteria and broader MCP extensions remain independently unqualified. Earlier
timeouts, superseded attempts and their corrections remain in the
[validation history](docs/validation-history/pending-batch-results.md); none is
treated as a deferred task or as additional feature completion.

## Stage 1 — Correct core execution

- [x] **S1-01** (M) — Pin the supported OWS schema, release status and semantic profile; reject unsupported definitions clearly.
  Verified at `df47361`: [admission profile](docs/workflow-admission.md) and
  [acceptance evidence](PROJECT.md#stage-1-admission-work--2026-10-11-verified).
- [x] **S1-02** (L) — Replace the partial expression evaluator with validated jq behavior and consistent data/type handling.
  Verified at `3ab2e73`: [jq semantics and limits](docs/workflow-expressions.md) and
  [acceptance evidence](PROJECT.md#s1-02-expression-work--2026-10-11-verified).
- [x] **S1-03** (M) — Fix input/output/export ordering, context replacement, task-local data and immutable branch input.
  Verified at `56e9f2c`: [data pipeline](docs/workflow-data-flow.md) and
  [acceptance evidence](PROJECT.md#s1-03-data-flow-work--2026-10-11-verified).
- [x] **S1-04** (M) — Preserve transitions, loop/condition rules, and the different scopes of exit and end.
  Verified at `0dc871d`: [control flow](docs/workflow-control-flow.md) and
  [acceptance evidence](PROJECT.md#s1-04-control-flow-work--2026-10-11-verified).
- [x] **S1-05** (L) — Compile individual tasks and routing to native LangGraph nodes/tasks; keep native checkpoints private.
  Verified at `6a3afd7`: [native task execution](docs/native-task-execution.md) and
  [acceptance evidence](PROJECT.md#s1-05-native-task-execution--2026-10-11-verified).
- [x] **S1-06** (M) — Provide one-container embedded defaults; separate workflow behavior from external bootstrap/provider settings.
  Verified at `c2094a0`: [embedded bootstrap defaults](docs/embedded-bootstrap.md) and
  [acceptance evidence](PROJECT.md#s1-06-embeddedbootstrap-defaults--2026-10-11-verified).
- [x] **S1-07** (M) — Complete reusable definitions, imports, references, validation, version resolution and safe serialization.
  Verified at `f7be5d1`: [reusable resolution](docs/reusable-definitions.md),
  [schema resources](docs/schema-resources.md) and
  [acceptance evidence](PROJECT.md#s1-07-reusable-definitions-and-resource-identity--2026-10-11-verified).
- [x] **S1-08** (M) — Verify the current implementation against every tracked feature before claiming it complete.
  Verified at `a1cbae8`: [all 658 implementation outcomes](docs/current-implementation-audit.md)
  and [acceptance evidence](PROJECT.md#s1-08-current-implementation-audit--2026-10-11-verified).
  Audit completion does not close the remaining feature gaps or proposed full acceptance tests.
- [x] **MIG-02** (S) — Archive the three preserved predecessors after consolidation is merged.
  All three archived states confirmed against GitHub metadata; source preservation checks pass.
  See [archive and rollback](docs/agent-runtime-consolidation.md#archive-and-rollback).

## Stage 2 — Reliable execution and recovery

- [x] **S2-01** (M) — Preserve ordered fork results, branch isolation, reducers and state-collision behavior.
  Runtime verified at `6c84072`, with additional cross-adapter restart fixtures at
  `ad33b4f`: [fork behavior](docs/workflow-forks.md) and
  [acceptance evidence](PROJECT.md#s2-01-ordered-fork-results--2026-10-11-verified).
  Public native channel/reducer extensions remain S4-01/S4-02; full proposed
  criteria and independent JS qualification remain S4-03/S4-04.
- [x] **S2-02** (L) — Implement first-completed competitive forks, durable winner selection and loser cancellation.
  Runtime verified at `2fbe548`, repeated-scope recovery at `51c204e`, and all three
  common PostgreSQL bindings at `81d27b3`: [fork behavior](docs/workflow-forks.md) and
  [acceptance evidence](PROJECT.md#s2-02-competitive-fork-decisions--2026-10-11-verified).
  General pending effects/compensation and full native/JS/proposed criteria retain later-stage owners.
- [x] **S2-03** (L) — Prove native checkpoint recovery and reconcile native state with common invocation/side-effect records.
  Accepted finite profile; [retained revisions, validations and exclusions](docs/validation-history/backlog-task-notes.md#s2-03).
- [x] **S2-04** (M) — Complete retry predicates/backoff/jitter, task/workflow timeouts, deadlines and exception handling.
  Accepted finite profile; [retained revisions, validations and exclusions](docs/validation-history/backlog-task-notes.md#s2-04).
  Requalified: Windows run `38632792174` failed the duration-bound retry output
  assertion on both engines. The retry cases now pass in the hosted Windows,
  Linux and PostgreSQL jobs at `ee88944`. See the
  [exact-source history](docs/validation-history/pending-batch-results.md#windows-timing-suite-follow-up-at-8183776).
  The checked finite profile remains the earlier accepted scope.
- [x] **S2-05** (L) — Add an embedded durable event inbox/outbox, correlation, duplicate/late-event handling and restart recovery.
  The finite profile is verified at runtime source `143d38a` and publication
  `58de90e`; all fourteen requirements and embedded capability reports passed.
  Regression requalification at `9d4d3ec` corrected the nondurable-listener
  test to expect capability rejection before ownership, with unchanged input
  and state. A pre-ownership invoke reorder broke Windows gRPC and PostgreSQL
  approval gates and was reverted. The corrected event cases pass in the hosted
  Windows and Linux jobs at `ee88944`. See the
  [verified profile](PROJECT.md#s2-05-embedded-event-work--2026-10-12-verified)
  and [regression record](docs/validation-history/pending-batch-results.md#event-backend-admission-order-follow-up-at-9d4d3ec).
- [x] **S2-06** (L) — Add durable timers and missing schedule/event-trigger semantics; avoid keeping waits in sleeping tasks.
  Verified at `3f568e5`: common timer decisions, native nonresident suspension,
  fenced schedule slots, bounded calendars and atomic embedded event-created
  invocations. All six configured workflows, actual PostgreSQL, four runtime
  image capability observations, Windows, native CTK/benchmarks and audits pass.
  A later PostgreSQL race at `5f11067` exposed an unbound `$resume_input` when
  timer delivery won a manual-resume race. Source `a77678a` sets or clears that
  value on every inline and durable wait. The timer cases pass in the hosted
  Windows, Linux and PostgreSQL jobs at `ee88944`. The checked finite profile
  remains the earlier accepted scope.
  See the [finite acceptance record](docs/s2-06-timer-schedule-acceptance.md).
  Child lifecycle, external transports, full proposed/JavaScript and broader
  deployment scaling remain separately gated.
- [x] **S2-07** (L) — Complete recursive, nested and asynchronous child workflows with budgets, identity and cancellation.
  Verified finite CH01-CH10 profile at `6b23e5d`: immutable root quotas and
  pinned child identities/input, finite recursion, detached independent lifetime,
  parent-owned nonresident waits and private native fork reentry, original
  deadlines and synchronous cancellation. Actual process stop, corruption,
  context/version isolation, competing workers and stale common/native fences
  pass on both principal SDKs and PostgreSQL. All six configured workflows,
  four images, seven audits, CTK provenance and two native benchmarks pass.
  Earlier failures remain historical. See the
  [verified acceptance](docs/s2-07-child-workflow-acceptance.md).
  General lifecycle/uncertain external actions and compatible migration retain
  S2-08/S2-09 ownership; full proposed/JavaScript gates remain Stage 4.
- [x] **S2-08** (L) — Complete cancellation, termination, compensation and idempotent external-action recovery.
  Verified finite LC01-LC08 Python profile at `96ce610`: atomic authorized
  cancellation and lease revocation, host drain/ownership-loss separation,
  explicit child-scope controls, distinct logical operation keys with retained
  retry/legacy identities, opt-in trusted HTTP outcome lookup without business
  replay, and explicit compensation with visible failure/uncertainty. Both
  principal SDKs pass all 46 new cases on SQLite and actual PostgreSQL;
  process-stop, corruption, Windows, four images, seven audits, CTK provenance
  and two native benchmarks pass. Earlier failures remain historical. See the
  [verified lifecycle acceptance](docs/s2-08-lifecycle-acceptance.md).
  No automatic remote rollback or general exactly-once guarantee is claimed;
  S2-09's finite continuation policy is verified, while in-place migration,
  full proposed criteria and JavaScript remain outside its qualified scope.
- [x] **S2-09** (L) — Define compatible workflow-version migration, crash/replay behavior and recovery diagnostics.
  Verified finite VM01-VM08 continuation/recovery policy at PR head `9578459`.
  Retained definitions continue under the original identity; changed profiles
  and unapproved in-place mappings reject; diagnostics remain bounded and
  owner-authorized. ADK/LangGraph, SQLite/PostgreSQL, process-stop, packaging,
  Windows and hosted gates pass. A086/T44 successful in-place mapping and full
  history remain explicitly unsupported. See the
  [acceptance record](docs/s2-09-version-recovery-acceptance.md).

## Stage 3 — Agents, tools and integrations

- [x] **S3-01** (M) — Complete MCP tools/resources/transports/authentication with pinned official SDKs and integration tests.
  Verified finite Python MCP01-MCP08 profile at exact source
  `af4acd61c200787fb68248b2d180ba69efb8c837`. CI, PostgreSQL, Agent Framework,
  External Sandbox, Security and Docs all passed. Full MCP conformance,
  JavaScript and proposed T29/T30/T31 remain open. See the
  [acceptance record](docs/s3-01-mcp-acceptance.md) and
  [exact-source results](docs/validation-history/pending-batch-results.md#exact-source-qualification--af4acd6).
- [x] **S3-02** (L) — Complete the finite Python profile for workflow-to-agent and agent-to-workflow A2A invocation, exposure, lifecycle and interoperability.
  Verified at exact source `3b6b32994d45bdb4cedb1135720da12fc4fe29ef` after
  all six hosted workflows passed: CI, PostgreSQL CI, Agent Framework CI,
  External Sandbox CI, Security and Docs. The finite profile covers pinned
  A2A SDK 1.2.2 / wire 1.0, advertised JSON-RPC and HTTP+JSON, ADK and
  LangGraph, SQLite and PostgreSQL, bounded lifecycle/recovery, and the named
  authenticated interoperability cases. Durable Task/receipt expiry, push,
  delegated identity, JavaScript and full protocol/proposed criteria remain
  outside this qualification. The finite S3-02 profile explicitly excludes
  durable Task/receipt expiry; no retention duration is selected. See the
  [finite acceptance record](docs/s3-02-a2a-acceptance.md)
  and [exact-source validation](docs/validation-history/pending-batch-results.md#exact-source-qualification-3b6b329).
- [x] **S3-03** (L) — Complete HTTP/OpenAPI/gRPC/AsyncAPI, function and background-operation adapters as required by the inventory.
  Verified finite profile at `f66cd23`: Admitted shared HTTP/OpenAPI/gRPC and pure AsyncAPI operations, supported functions and published opt-in internal SQLite Python background jobs, with common source/receipt/ownership/deadline controls.
  External broker delivery remains conditional; PostgreSQL/external background supervisors, background JavaScript and unadvertised executable/container profiles remain unsupported.
  See [acceptance](docs/s3-03-operation-adapters-acceptance.md#exact-source-qualification-f66cd23) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-f66cd23).

- [x] **S3-04** (M) — Complete executable-operation portability through the existing SandboxManager and proven isolation profiles.
  Verified finite profile at `d72781f`: Finite Python captured-source registry/admission/recovery and common awaited Python/JavaScript/shell execution, return projections, process controls, source identity and existing selected external sandbox boundaries.
  Background activation remains S3-03; captured-source/background JavaScript, wider container policies, unsupported platform controls and independent JS workflow parity remain excluded.
  See [acceptance](docs/s3-04-executable-source-acceptance.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

- [x] **S3-05** (M) — Reuse durable protected approvals; add reassignment, escalation, waiting, denial/expiry and resume tests.
  Verified finite profile at `d72781f`: Finite default-disabled protected-approval v1: authenticated assignee/reassignment/escalation, revisioned denial/expiry/response validation, immutable audit/proof and native/process recovery on both principal engines and databases.
  Delegated consent/identity-platform work remains conditional S4-11; full proposed and independent JS criteria remain separate.
  See [acceptance](docs/s3-05-protected-approval-acceptance.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

- [x] **S3-06** (L) — Complete identity propagation, credential references, policy/audit/isolation and authorization within existing contracts. Delegated token exchange and consent remain conditional S4-11 work.
  Verified finite profile at `d72781f`: Existing-contract identity propagation, strict bearer/API-key ingress, original authority, exact policy/resource/credential decisions, task scopes, memory isolation, audit/recovery fences and direct literal credential projection.
  Multi-tenancy, delegated token exchange/consent, encoded-secret taint analysis and hard process isolation are excluded; S4-11 stays conditional.
  See [acceptance](docs/s3-06-identity-security-acceptance.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

- [x] **S3-07** (M) — Finish all eight legacy agent patterns as bounded OWS workflows or explicit native extensions.
  Verified finite profile at `d72781f`: All eight bounded OWS recipe families with named roles, original caller/role policy intersection, quotas/tool bindings, protected approval/coordinator lineage and known/uncertain process recovery.
  Arbitrary dynamic teams, recursive autonomous planners, provider-specific native APIs and full proposed/JS coverage are excluded.
  See [acceptance](docs/s3-07-agent-pattern-acceptance.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

- [x] **S3-08** (L) — Port selected ADK compiler/provider/broker/memory patterns and fixtures against canonical contracts.
  Verified finite profile at `d72781f`: Selected independently adapted compiler/provider DTO and service patterns, bounded common memory, embedded event codec/admission/ACK seams and original-source/native process recovery.
  Remote broker/vendor interoperability and transport selection guarantees beyond the recorded finite profile remain excluded; frozen predecessor code is not runtime code.
  See [acceptance](docs/s3-08-selected-adapter-acceptance.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

## Stage 4 — Advanced features and full verification

- [x] **S4-01** (M) — Implement versioned native YAML metadata extensions with capability admission; reject unsupported requests.
  Verified finite profile at `d72781f`: Versioned native metadata declaration and exact capability admission, required/optional semantics and engine/backend checks with unsupported required requests rejected before mutation; real channel/Command witnesses and ADK rejection.
  This qualifies the declaration/admission boundary, not the wider S4-02 native features or independent JavaScript engine.
  See [acceptance](docs/s4-01-native-extension-acceptance.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

- [ ] **S4-02** (L) — Add declared native channels/reducers, Command/Send, memory, streams, state updates, replay and time travel.
  Verified finite components cover declared channels/routing, configured native
  filtered/semantic memory, public values/updates streams and state/history
  reads. The configured original-owner root update/recovery source profile is
  merged in PR #92 (`6ec11f1`), including bounded HTTP work, cancellation draining,
  restart-safe proof inspection, configuration-only examples and continuation;
  see the [profile guide](docs/native-state-updates.md).
  A separate opt-in task-stream source profile projects native task lifecycle
  statuses without native identifiers or payloads. Local SQLite/PostgreSQL,
  owner isolation, failure/suspension/resume and ADK rejection evidence is
  recorded in [stream acceptance](docs/s4-02-native-streams-acceptance.md);
  hosted qualification and full T50 remain open. A test with all modes in one
  workflow passes locally on both stores.
  A `langgraph.streams.tools@1.0.0` profile reports the name and status of agent tool calls,
  with local SQLite/PostgreSQL evidence, and passes all six hosted workflows at `02fbf9c`.
  A separate checkpoint-stream source profile requires state read and the base
  stream profile, and emits only opaque root checkpoint references. References
  are observations rather than proof of retained state; inspection retains its
  independent authority and evidence checks.
  A separate debug-stream source profile projects timestamped native task and
  root-checkpoint events without SDK identifiers, state or internal scheduler
  details; other native stream modes and full T50 remain open.
  A separate custom-stream source profile uses native SDK writes for declared
  root-task diagnostics, with bounded literal or task-output data and no
  publication to the Open Workflow business event bus. Observation failures
  do not change workflow execution. Its frozen hosted native-stream job passed
  189 cases with zero skips; the overall workflow and full T50 remain open.
  A separate direct-nested-do subgraph-stream source profile projects public
  child updates while retaining physical child checkpoint identity. Local
  SQLite/PostgreSQL, process-exit, replay/branch and admission checks pass;
  the source-matched hosted stream job passed at `2b263f9`, whose wider hosted
  workflow was cancelled. Broader child scope shapes and full T50 remain open.
  A follow-up fixes a stale interruption marker on a backward route after a
  nested wait, with and without subgraph streaming; its `e1995c5` hosted
  PostgreSQL workflow passed. See the same acceptance record for separate
  regression and process-restart evidence.
  A bounded literal-loop source profile preserves per-iteration checkpoints
  and passed its `24ee552` hosted PostgreSQL workflow. Two nested loop levels
  passed the `709af1e` hosted PostgreSQL workflow; a locally qualified candidate
  extends the bound to three levels and passed its `4205f55` hosted PostgreSQL
  workflow. Direct try/catch passed the `2604b12` hosted PostgreSQL workflow;
  try/catch inside bounded loops passed the `366928b` hosted PostgreSQL workflow;
  bounded loops inside try/catch passed the `e553f80` hosted PostgreSQL workflow
  (407 stream cases, zero skips; all 19 jobs passed). Broader shapes remain open.
  A two-direct-loop candidate passes 100 focused Windows cases and 600 frozen
  Linux stream/recovery cases with zero skips. Corrected source `8d791dc` passes
  all 19 hosted PostgreSQL jobs (439 stream cases, zero skips), but full CI
  remains unqualified at 89.20% core coverage and a Windows aggregate timeout.
  Follow-up `356ebb3` passes the root coverage gate and Windows shards; its only
  failed CI job is the LangGraph suite, which reached the 60-minute limit at 99%.
  A `langgraph.streams.messages@1.0.0` profile streams model answer text, with local
  SQLite/PostgreSQL evidence and hosted CI and PostgreSQL workflows at `5f7b971`.
  Its existing loop/nesting limits and rejection gates are preserved.
  The JavaScript component reports the base, task, message, custom and tool events to its host only.
  Native memory now has [tests of the whole public profile](docs/s4-02-native-memory-acceptance.md#whole-public-profile-candidate--2027-01-02)
  on both stores, a hosted PostgreSQL job, and much faster authorization checks. This is local evidence; the hosted run is open.
  The first full qualification exposed CI setup, dependency-audit and aggregate
  stream-job allowance gaps; corrections and retained failures are recorded in
  the [2026-11-19 audit](docs/validation-history/project-status-2026-11-19.md).
  See [stream acceptance](docs/s4-02-native-streams-acceptance.md).
  PR #93 (`b363f10`) adds immutable replay/branch policies, explicit effect
  acknowledgement and selected-checkpoint preflight with historical root/scope
  closure and original/current authority. The private SDK writer now commits
  that closure and native proof atomically under a pre-reserved target lease.
  A private common registry records lineage and source-backed receipt mappings;
  an explicit scoped gate checks effect policy at the common action boundary.
  The current development branch adds proof inspection and a root-only private
  replay projection with source-backed receipt remapping and scoped effect
  checks. A focused SQLite/PostgreSQL run passes 16 cases, including real native
  replay under both effect policies; this is not public invocation admission.
  A newly initialized engine can reconstruct the private binding and continue
  a manually staged root replay under either effect policy on SQLite and
  PostgreSQL. The development branch also atomically records a private target
  reservation, reopens its request, reconstructs the historical basis, and
  recognizes an already committed fork. A private coordinator now reconciles
  reservation, admission, native fork, lineage binding and continuation; 14
  SQLite/PostgreSQL coordinator and real process-interruption cases pass.
  A separate SQLite/PostgreSQL process-kill test during a model call fails closed
  without repeating the uncertain effect.
  The private root coordinator also replays from a later completed-task prefix
  (locally verified on SQLite and PostgreSQL for one- and two-task prefixes).
  Broader checkpoint/scope remapping and full lifecycle gate installation remain
  open. The finite public replay and branch profiles are described below; they do
  not establish broader attribution or scope support. Storage atomicity alone does not make a
  business fork safe to resume. A private root branch projection now replaces
  schema-validated data at the last completed root task and is exercised through
  a manually staged native fork, receipt binding and continuation on SQLite and
  PostgreSQL. Private reservation now supports exact retry, fresh-service
  reconstruction and a process stop immediately after reservation on both
  stores. An opt-in public root branch source profile now admits and continues
  attributed branches, with local SQLite/PostgreSQL HTTP and process-stop
  evidence. Owner state views now also verify retained lineage before projecting
  branch and replay targets. Root replay and branch now also preserve a bounded
  closure of completed nested scopes whose tasks were visited once per occurrence; local
  SQLite/PostgreSQL evidence covers two nested levels, effect policies, proof
  damage, fresh-engine inspection and injected interruption after the fork.
  Completed child occurrences can also retain verified forward routes that skip
  child tasks, with consecutive checkpoints proving each occurrence's visits.
  Complete-looking cumulative counts are checked against predecessor checkpoints
  so repeated visits cannot be hidden by an earlier skipped occurrence.
  Completed child scopes also verify route order when every task was visited,
  rejecting backward paths before allocating a lineage target.
  Declared append and last-value channel snapshots also survive root lineage,
  including a completed nested scope, with local reducer/restart evidence.
  Native Command destinations now survive the fork, with retained SDK scheduling
  checked against the attested next node and local jump/tampering evidence.
  Verified forward routes through root `set`/`call`/`switch` and completed
  nested `do`/`for` tasks with forward child routes and non-competing fan-outs may skip tasks before a
  selected checkpoint; ambiguous backward attribution fails before reservation.
  A completed child may exit its own scope without ending the parent workflow.
  Supported forward-route prefixes validate the declared successor after a
  completed nested task instead of accepting an arbitrary later node.
  The root lineage source profile also permits bounded, non-competing native
  Send fan-outs, preserving earlier branch effects and applying the target's
  effect policy to later ones.
  Updated root checkpoints now retain their attested source control dependencies;
  later source updates do not alter the selected state or prevent an exact retry.
  Waiting replay/branch targets can receive declared, authorized root updates
  while retaining both source lineage and ordered target-control proofs.
  Bounded replay and branch generations retain and reverify their ancestor
  effects and lineage proofs; lineage cycles and depth overflow fail closed.
  Descendant replay process stops after the fork or during an effect recover
  with the same target and do not repeat uncertain effects on SQLite/PostgreSQL.
  Root replay also accepts a proof-verified retained initializer, starting a new
  identity before the first task under the declared effect policy. Local checks
  cover both storage backends and retry/source limits; hosted qualification and
  broader time-travel profiles remain open.
  The coordinator now rechecks all required workflow capabilities before a new
  replay or branch reservation and again before recovering a reservation. The
  previously failing unsupported-source rejection test is retained as regression
  evidence; broader full qualification remains open.
  Broader nested scope and real process-stop qualification remain open.
  The frozen public branch PostgreSQL job passed;
  broader profiles and full hosted qualification remain open; see the
  [lineage record](docs/s4-02-native-lineage-acceptance.md#public-root-branch-source-profile--2026-11-02)
  and [operator guide](docs/native-state-branch.md).
  Frozen `479906c`
  passes 538 native combined cases per platform, zero skips and 1,288 unchanged
  Linux inputs; unchanged core/ADK inputs at `81691b7` pass 881/26 cases. See
  [lineage acceptance](docs/s4-02-native-lineage-acceptance.md) for source-matched
  qualification and retained development failures/corrections.
  Continue broader native profiles and replay/time-travel branches, preserving
  new business identity, immutable lineage and explicit effect policy. Broader
  memory T51/T68, stream modes/T50, native scope, T45/T49 and full S4-02 acceptance
  remain open, as does hosted qualification of the direct-child routing/scope
  process-stop repair. Preserve common authority, ownership, receipts and private
  checkpoints. See [channels](docs/s4-02-native-channels-acceptance.md),
  [memory](docs/s4-02-native-memory-acceptance.md),
  [streams](docs/s4-02-native-streams-acceptance.md),
  [state controls](docs/s4-02-native-state-acceptance.md),
  [public replay admission design](docs/s4-02-public-replay-admission-design.md) and
  [opt-in replay route](docs/native-state-replay.md) (HTTP tests pass on SQLite and
  PostgreSQL, including per-source and depth limits; a configuration-only example, crash/restart through
  the route, cancellation of a running target, graceful shutdown, a changed policy and
  revocation during a running replay; hosted Linux qualification at a frozen commit is
  [recorded](docs/validation-history/s4-02-public-replay-hosted-qualification.md)),
  [retained component history](docs/validation-history/s4-02-component-notes.md)
  and the [integration record](docs/validation-history/main-integration-2026-10-25.md).

- [ ] **S4-03** (L) — Implement and independently qualify JavaScript/TypeScript; keep Python-only and JS-only differences visible.
  The optional TypeScript package admits official OWS definitions and executes
  literal set/do/raise, try/catch (literal error filters, `when`, `exceptWhen`, `retry`), fork
  jq 1.8.2 `set` expressions, `switch`, `for`, task `if`, `input.from`, `output.as` and
  `export.as`, workflow `input.from` and `output.as`, data schemas, inline or from documents that the host passes, core's runtime variables and workflow and task `timeout` and errors, retry policies, timeouts and functions in `use` through actual native
  graphs. Four hundred eleven shared success/fault fixtures match across
  ADK, LangGraph Python and Node, also in hosted CI at `f6da5e1`, like all shared cases below; the
  `llm` and `agent` calls, and so the default workflow, run with a model and tools supplied by the
  host and match 124 more shared cases;
  a fork branch that fails, ends the workflow or wins a race stops the others as in 55 shared cases on both Python engines;
  `call: http` reaches only hosts that the host allows and matches 87 shared cases; under the same limits `call: openapi` matches 225, `call: mcp` over HTTP 290 and `call: a2a` 441;
  `run: workflow` starts workflows that the host passes and matches 103 shared cases; in a stored run it can also start one with `await: false`;
  `emit` publishes through a function of the host and matches 147 shared cases;
  `wait` pauses within the running process and matches 91 shared cases;
  `listen` takes events that the host gives to the store of a run and matches 185 shared cases;
  the host can keep a run in a SQLite file and continue it after a crash without repeating a call, also in hosted CI at `a023183` (local tests stop runs at every write), and can cancel such a run for good;
  `runSchedule` follows a `schedule` with `every`, `after`, `cron` or `on` in such a file, with 144 shared cases for `cron`;
  `evaluate.mode` can be `strict` or `loose`, with 120 shared cases;
  a workflow can declare custom stream events of its own, with 25 shared runs;
  the host can observe native value, update, task, message and tool events, which match LangGraph
  Python on 104 shared runs; an agent can remember entries of one owner in a SQLite file of their own, with 39 shared cases;
  agents can call MCP, A2A and OpenAPI tools that the host configures, with 21 shared cases;
  the host receives the public identity of each run, with the fingerprint that core gives the workflow, in 24 shared cases, and core's common lifecycle events, in 25, or those of the specification, in 32;
  runs, schedules and events belong to an owner that the host authenticates;
  the Node package has 3302 tests. This remains a component, not
  a complete engine adapter.
  Other durable services, the built-in knowledge tool, other protocol calls, and full runtime behavior
  remain missing. See the
  [execution scope](docs/s4-03-javascript-execution-acceptance.md),
  [comparison scope](docs/s4-04-literal-parity-acceptance.md) and
  [integration record](docs/validation-history/main-integration-2026-10-25.md).

- [ ] **S4-04** (L) — Automate official CTK plus all proposed tests, schema constraints, parity and cross-engine outcome checks.
  The 13-case actual native outcome comparison requires one source, exact SDK/
  runtime versions and matching fixture/schema bytes; all 13 outcomes pass the
  hosted aggregate at `5310f5a`. Existing selected Portable Profile CTK automation does not
  cover the full proposed inventory. Of the 443 proposed tests, 250 are
  [executed](docs/validation-history/s4-04-proposed-tests.md) with shared fixtures on ADK,
  LangGraph Python and JavaScript, none is verified, and the others are unmapped; 741 of the
  774 schema constraints are executed against the packaged schema with Python, and give the
  same verdicts on the JavaScript engine's validator; 730 are also shown in whole workflows
  ([required](docs/validation-history/s4-04-schema-required-constraints.md),
  [value](docs/validation-history/s4-04-schema-value-constraints.md),
  [masked](docs/validation-history/s4-04-schema-masked-constraints.md) and
  [JavaScript](docs/validation-history/s4-04-schema-javascript-constraints.md) evidence),
  the other 33 remain unmapped with specific reasons, and none is verified. Its integrity
  checks are not conformance evidence. See the
  [comparison scope](docs/s4-04-literal-parity-acceptance.md) and
  [coverage bridge](resources/compatibility/README.md) and
  [schema-constraint worklist](docs/s4-04-schema-constraint-worklist.md) and
  [proposed-test feasibility](docs/s4-04-proposed-test-feasibility.md).

- [x] **S4-05** (M) — Complete execution history, tracing, lifecycle metrics, correlation, provenance and replay diagnostics.
  Verified finite profile at `f66cd23`: Bounded persistent sanitized lifecycle history/replay, opt-in invocation/task spans and generated contexts, optional HTTP propagation, low-cardinality metrics and authorized common provenance/recovery diagnostics.
  History is diagnostic, not an atomic audit or resume authority. Incoming trace propagation, vendor exporters, durable spans and native checkpoint readiness inspection are not implemented.
  See [acceptance](docs/s4-05-observability-acceptance.md#exact-source-qualification-f66cd23) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-f66cd23).

- [x] **S4-06** (M) — Run matched latency/CPU/memory/concurrency/persistence/recovery benchmarks; publish measured results.
  Verified finite profile at `d72781f`: Retained matched ADK/LangGraph x SQLite/PostgreSQL 30/5/8/3 benchmark report with latency, invocation CPU, lifetime peak RSS, concurrency, creation/footprint and timed service restart/resume correctness.
  Runner-specific measurements are not capacity guarantees; persistence I/O is included in latency, PostgreSQL size is whole-service and recovery timings use same-process reinitialization. Physical-stop proof remains separate.
  See [acceptance](docs/benchmarks.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

- [x] **S4-07** (M) — Keep CI, builds, releases, capability reports and rollback tied to verified versions and acceptance gates.
  Verified finite profile at `f66cd23`: Source/version matched validation and image gates, immutable matched release-image manifest generation and required assembly, explicit operator rollback policy and separately opt-in automation.
  No publication, deployment, registry/index ownership claim, automatic rollback/checkpoint migration or optional-engine production target is performed or qualified.
  See [acceptance](docs/s4-07-release-gates-acceptance.md#exact-source-qualification-f66cd23) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-f66cd23).

- [x] **S4-08** (M) — Decide and document old openworkflow_adk import/CLI/package compatibility; port useful developer tooling.
  Verified finite profile at `d72781f`: Canonical package/import and CLI policy, no predecessor shims, source/qualified-OCI delivery, disabled Python index publication, separate-environment manual migration and real owa validate schema/compiler checks.
  No package transfer/index publication, managed consumer migration or checkpoint migration was performed; future publication requires ownership/version/consumer evidence.
  See [acceptance](docs/s4-08-compatibility-decision.md#exact-source-qualification-d72781f) and [the source-matched results](docs/validation-history/ready-tasks-2026-10-25.md#exact-source-qualification-d72781f).

- [ ] **S4-09** (L) — Preserve ENGINE-5 through ENGINE-8 as optional Agent Framework hardening; activate only after an explicit support decision and require isolated native durability, security, and release acceptance.
  Activation needs a named user need, deployment target, compatibility promise,
  and rollback owner. Until then, keep the adapter optional and CI/evaluation
  only; see the [production-readiness plan](docs/agent-framework-production-readiness.md).
- [ ] **S4-10** (L) — Preserve EVENT-1 through EVENT-5 as conditional external event integration; select a real consumer and transport plus delivery, security, and operational contracts before broker, AsyncAPI, or push implementation.
  The event track is not a runtime task until a consumer and deployment
  requirements are recorded; see the [event integration readiness plan](docs/event-integration-readiness.md).
- [ ] **S4-11** (L) — Track multi-tenancy and RFC 8693/delegated consent as conditional identity-platform work; start only on concrete requirements and use standards-based trust without making OWA an identity provider.
  Multi-tenant isolation and delegated-user identity remain deployment/identity
  platform responsibilities until a concrete use case defines owners and trust
  boundaries; see [security decisions](docs/protocol-security-decisions.md).

## Completion rule

Close a task only when its mapped features have tested outcomes, failure/restart behavior where applicable, and recorded evidence for each supported backend. Unsupported or conditional features stay visible. Existing CTK profile results are not full OWS conformance. Do not label copied source or proposed tests as implemented capabilities.

Earlier completed release/readiness work and deferred details are preserved in [the previous backlog](docs/backlog-before-consolidation-2026-10-11.md). Optional Microsoft Agent Framework hardening, external event transports, push notifications, multi-tenancy and delegated identity remain conditional; tracking them does not activate them automatically.

## Deferred tasks

No active backlog task is currently deferred. Actionable validation failures
remain with their original task. Move an entry here only when the blocked-task
rule applies, preserving its unchecked scope and the full deferral record.
