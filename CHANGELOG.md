# Changelog

All notable changes to the Open Workflow Agent are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- A workflow with many calls under execution authorization is much faster. Each authorization check verified the same records
  several times; it now verifies each record once.

## [0.3.0] - 2027-01-02

Workflows now follow the Open Workflow 1.0.3 specification much more closely, and they survive a stop of the process. Some of these
corrections change what an existing workflow does. Read the next section and the
[upgrade notes](docs/troubleshooting.md#upgrade-notes) before you upgrade.

### Changed behaviour that can affect existing workflows

- Waiting invocations and schedules of 0.2.0 are not taken over. Finish or cancel them before the upgrade. Approvals and memory are kept.
- Only `${ ... }` is an expression. A plain string such as `.value` or `$input` is now text. Previously it was evaluated. To keep the old
  form, write `evaluate: {mode: loose}` in the workflow.
- Expressions run on jq 1.8.2 instead of a small built-in subset, so pipes, functions and operators work. Previously an expression
  that was not understood, such as `${ .list | map(. + 1) }`, came back as text.
- `fork` returns the list of the results of its branches, in the order in which they are written. Previously it merged them into one object.
- `POST /v1/invoke` answers `waiting` at once when a workflow reaches `wait` or `listen`. Previously the request stayed open until the end.
  The [API guide](docs/api.md#resume-an-invocation) says how to get the result.
- `run` returns the standard output as text unless `return` says otherwise, and the exit code is called `code`. Previously it always
  returned an object with `exitCode`, `stdout` and `stderr`.
- `raise` needs an error with `type` and `status`. A plain text as the error is refused.
- A schedule with `after` repeats after each successful run. Previously it ran once. Runs of `every` may overlap.
- A workflow file in which a key appears twice is refused.
- The Compose file of the repository starts one engine with SQLite. PostgreSQL needs `-f compose.postgres.yaml`.

### Added

- Waits, timers, events and schedules are stored and go on after a restart. Schedules also take `cron` and `on`, which starts a run for events.
- `fork` with `compete: true`, retries with backoff, timeouts of tasks and workflows, named errors, timeouts, retries and functions in
  `use`, and child workflows with limits for depth and number.
- Recovery after a stop of the process: results of finished actions are kept and not repeated, and an action whose outcome is unknown is
  reported instead of repeated. `GET /v1/invocations/{id}/recovery` says what an invocation is waiting for.
- Calls to gRPC, AsyncAPI and local MCP servers over standard input and output, MCP and A2A through the official SDKs, and OpenAPI calls from a pinned
  document. Scripts can also be JavaScript. All of these need a configuration.
- Approvals with an assignee, reassignment, escalation and expiry, and permissions for each action of a workflow. Both are off by default.
- Execution history, tracing and limits for model calls and memory. All are off by default.
- Opt-in LangGraph profiles for channels, commands, memory, semantic memory, streams, and reading, changing, replaying and branching
  the state of a workflow. They are still being extended, see [TODO.md](TODO.md).
- LangGraph source profile `langgraph.streams.messages@1.0.0`: workflows that
  declare it stream model answer text to the original owner while the model call
  is running. LiteLLM requests use provider streaming only for these workflows.
- LangGraph source profile `langgraph.streams.tools@1.0.0`: workflows that declare it report to the original
  owner when a tool call of an agent starts and how it ends, without arguments, results or error details.
  The JavaScript engine component reports the same events to its host.
- The experimental JavaScript engine component runs task `if`, `input.from`,
  `output.as` and `export.as`, workflow-level `input.from` and `output.as`, inline
  JSON Schema 2020-12 data schemas, workflow and task `timeout`, named errors, retry
  policies and timeouts and functions in `use`, `catch.when`, `catch.exceptWhen` and `catch.retry`, and provides core's
  runtime variables, matching both Python engines on shared fixtures. It also runs the
  `llm:1.0.0@default` and `agent:1.0.0@default` calls, and so the default workflow, with a
  model and tools supplied by the host, and it can report native value, update, task,
  message and tool events to the host. `wait` pauses within the running process. The host can
  keep a run in a SQLite file, which Node reads and writes without a new dependency; the same
  call then continues the run after a crash or restart and never repeats a call to the outside.
  Such a run can also `listen` for events that the host gives to the file, and can be cancelled for good.
  Its workflows can call functions of a catalog, whose documents the host gives; nothing is fetched.
  The host receives the identity of each run and its children; the workflow fingerprint is the one that the Python engines give.
  It can also receive the common lifecycle events, such as `TaskCompleted`, in core's CloudEvents form, and those of the specification.
  Runs, schedules and events can have an owner, so that events of one customer never reach the runs of another one.
  Storage files of earlier development versions are refused.
  A workflow with a `schedule` can be followed with such a file: `every`, `after`, `cron` and `on` start its runs.
  A stored run can start another workflow with `await: false`, which goes on as a run of its own.
  `AgentMemory` gives agents the tools `add_memory`, `search_memory` and `delete_memory`,
  and `protocolTools` the MCP, A2A and OpenAPI tools that the host configures.

- `use.extensions`: tasks that run before or after other tasks of a workflow, or in their place, on ADK, LangGraph and the JavaScript
  engine component. See [the rules](docs/task-extensions.md). Two extensions that can match the same task are refused.
- The lifecycle events that Open Workflow 1.0.3 defines (`io.serverlessworkflow.…`), as a second form of
  `/v1/events/lifecycle` and its stream with `form=specification`. They are off by default
  (`observability.specification_events`), hold no outputs, and leave the common events as they are.

### Changed

- Google ADK is updated from 2.7.1 to 2.17.1. It now accepts the OpenTelemetry version that this repository requires, so the
  override for it in the ADK package is gone.
- LangGraph is updated from 1.2.22 to 1.3.6, with its checkpoint packages for SQLite (3.2.0) and PostgreSQL (3.3.0), and
  the optional Agent Framework package to 1.29.0.
- The JavaScript engine component uses `@langchain/langgraph` 1.8.2 and `@langchain/core` 1.5.7.
- In the root package and the runtime images, LiteLLM is updated to 1.116.0, FastAPI to 0.170.9,
  Uvicorn to 0.58.0, HTTPX to 0.29.0, Pydantic to 2.14.4, Psycopg to 3.3.11, PyYAML to 6.0.5 and croniter to 8.0.1. Both sandbox
  controllers use the same FastAPI and Uvicorn.
- The MCP package is updated from 2.3.0 to 2.4.1, A2A from 1.2.2 to 1.4.1 and gRPC from 1.84.0 to 1.86.1, each after a review of
  its changes. As before, the clients refuse any other version.
- The Kubernetes sandbox controller image uses Python 3.15 instead of 3.14, and its build fails when `pip`, `setuptools`
  or `ensurepip` is left in the image. The Docker sandbox controller image uses Docker CLI 29.10.2.
- The separate core package (`core/pyproject.toml`) pins the same versions as the root package, and a test keeps it that way.
- FastEmbed is updated to 0.10.0 and NumPy to 2.6.0. LangGraph semantic memory binds an index to the exact library versions,
  so an existing index needs a new binding ID and an empty collection. Knowledge bases and other memory are not affected.
- Templates such as `https://example.test/items/{id}` in the addresses of `http`, `openapi`, `mcp`,
  `a2a` and `grpc` calls now follow the specification. A name without a value becomes empty text;
  previously the task failed. A dot belongs to the name, so `{pet.id}` is the property `pet.id` and no
  longer `id` in `pet`. Values are percent-encoded. Objects and arrays are an `expression_error`. Only
  addresses written in the workflow are templates, not those that an expression computes. **To migrate**,
  write nested values and runtime variables such as `{$context}` as an expression:
  `${ "https://example.test/items/" + (.pet.id | tostring | @uri) }`. `{$context}`, `{.id}` and other forms that the
  specification does not support are refused before the run. The JavaScript engine component
  supports the same templates.
- The `time` of an emitted event and the `instance` of an error must be a date and time (RFC 3339)
  and a JSON Pointer, or an expression. Previously other text such as `yesterday` was accepted, and
  an expression was refused although the specification allows it.
- A strict workflow whose expressions call a disabled jq function (`env`, `input`, `inputs`,
  `debug`, `stderr`, `modulemeta`, `halt`, `halt_error` or `now`) is refused before it starts.
  Previously it failed only when it reached the call, after earlier tasks had run. This also
  refuses workflows that never reach the call or handle its failure in jq.

### Security

- Cleared the fixable dependency advisories reported by the security audit:
  LiteLLM `1.101.3` (core moves from `1.98.0` to match the root), PyPDF
  `7.4.2`, FileLock `>=4.3.0` (locks resolve `4.3.3`), OpenTelemetry API
  `1.45.2` (ADK's exact API/SDK override moves with it), pyasn1 `0.6.5`, and in
  ADK Authlib `1.9.11`, joserfc `1.7.7` and sqlparse `0.6.1`. orjson `3.12.0`
  and Pillow `13.0.0` advisories have no fixed release yet and remain warnings
  under the existing audit policy. The new PyPDF version reindexes PDF knowledge.

### Fixed

- LangGraph: a workflow whose process stopped between storing the result of a task and the next checkpoint could, when
  resumed, end as completed without running the tasks that were left. It now runs them.
- LangGraph: a workflow whose process stopped just before the first step of a nested scope, such as the body of a loop or
  of a `try`, could not be resumed. It now continues.
- ADK and LangGraph: if a process stopped while the engine created its tables in a new database, the engine refused every
  workflow on this database from then on. It now creates the missing tables. A database in which a table is missing but
  another one holds data is still refused.
- A workflow that calls `delete_memory` with the ID `true` is refused. Previously it deleted entry 1.
- A workflow that handles the failure of a `listen` with `catch`, for example its timeout, now
  completes. Previously it failed at its end with `invalid invocation transition: waiting -> completed`.
- With `model.bounds` configured, a model call that is still running when the
  `timeout` of a surrounding scope ends now fails the workflow, as without
  `model.bounds`. Previously `catch` or a retry could repeat the call, although it
  may already have acted.
- A task that contains nested tasks (`do`, `try`/`catch`) now follows its own `then`
  when its last nested task used `then: continue` or `then: exit`. Previously the
  outer `then`, including `then: end`, was ignored and the next task ran.
- References in data schemas start from the nearest `$id`. Previously a relative reference in a
  schema document whose `$id` differs from its address could pass admission and fail during the
  run, and `not`, `if`, `oneOf` and `contains` ignored the `$id` of their own subschema.
- A schema document with a malformed `$id` or keyword is refused as an invalid data schema instead
  of ending admission with an internal error.
- The common runtime type check no longer fails on the optional `psycopg`
  imports in native memory storage when the `postgres` extra is not installed.

### Documentation

- Added readiness plans for a future Microsoft Agent Framework production
  decision and a concrete event integration, covering package isolation,
  checkpoint security, stable identities, CloudEvents, delivery semantics,
  replay, backpressure, and the prerequisites for an AsyncAPI binding.
- Expanded `TODO.md` with the ordered `READINESS-1` through `READINESS-3`,
  `ENGINE-5` through `ENGINE-8`, and `EVENT-1` through `EVENT-5` task map;
  the foundation tasks are verified. The Agent Framework and external-event
  tracks are explicitly optional and non-blocking for the current open-source
  core; they activate only when a concrete maintainer or adopter requirement
  exists.

## [0.2.0] - 2026-09-12

### Added

- Bounded inbound A2A stable-v1 profile behind deployment configuration:
  - Agent Card discovery at `/.well-known/agent-card.json`;
  - JSON-RPC `SendMessage`;
  - HTTP+JSON `/message:send`;
  - selectable `jsonrpc` (default) and `http_json` transports;
  - deployment-configured public base URL;
  - optional bearer authentication via a named security profile;
  - message/request bounds and sanitized transport-specific errors.
- Deployment-declared A2A skills (`a2a.skills`): each entry maps a skill id to
  an explicitly registered workflow; the Agent Card advertises exactly those
  skills, `message.metadata.skillId` routes the message, and unknown or
  ambiguous workflow names fail closed at startup or request time.
- Stable protocol baseline record covering Open Workflow `1.0.3`, A2A `1.0.1`, MCP `2026-07-28`, OpenAPI `3.2.0`, CloudEvents `1.0.2`, and AsyncAPI `3.1.0`.
- Protocol/security architecture decisions for named reusable security profiles, standard authorization vocabulary, A2A skill ownership, A2A Task projection, traffic-policy separation, and explicit enterprise identity boundaries.
- Deterministic stable-protocol client tests for the current MCP/A2A common-client migration.
- `RuntimeConfig.security.profiles`: a strict-parsed, named security profile section (`bearer`, `api_key`, `oauth2_client_credentials`, `mtls`) exposed through the main runtime YAML plus `OWA__SECURITY__...` overrides.
- Named security profiles now cover the approvals operator check (`approvals.operator_security_profile`, replacing the raw `approvals.operator_token`), external-catalog authentication (`workflow.external_catalogs.<name>.authentication.security_profile`), and per-tool authentication (`tools[].security_profile`) — all validated at startup and resolved fail-closed at request time. OpenAPI/A2A outbound tool calls forward profile headers.
- Per-principal A2A authorization (`a2a.authorization`): explicit deployment-owned allow rules (`message.send`, `tasks.get`, `tasks.cancel` on `skill:<id>`/`tasks` resources) evaluated against the authenticated profile principal; first matching rule allows, no match denies with a sanitized 403, and the capability block advertises whether enforcement is active (`SECURITY-4`, `A2A-2`).
- `protocols.security_profile`: workflow-initiated outbound protocol calls (`callHTTP`, `callMCP`, `callA2A`, `callOpenAPI`) resolve credentials from a named `bearer`/`api_key` security profile at call time (`SECURITY-1`).
- Secret-safety verification tests covering the A2A adapter path: Agent Card, capabilities, Task projections, protocol error bodies, and configuration validation errors never expose the resolved secret value (`SECURITY-3`).
- Protocol-native A2A async behavior (`A2A-6`): `SendMessageConfiguration.returnImmediately` starts the invocation and returns the Task projection immediately for `GetTask` polling; blocking sends return `result.task` when the workflow ends up waiting (`TASK_STATE_INPUT_REQUIRED`); resuming sends carry `message.taskId` and reuse the common fingerprint-verified resume contract, with sanitized `task_not_found`/`task is not accepting input` rejections.
- Bounded A2A streaming/resubscription (`A2A-7`): `SendStreamingMessage` (`message:stream`) and `SubscribeToTask` (`tasks/{id}:subscribe`) stream official `statusUpdate`/`artifactUpdate` frames translated from common lifecycle events over bounded SSE, with per-principal authorization, fail-closed backpressure, and no engine-native stream exposure.
- Principal-bound A2A task access (`A2A-8` through `A2A-10`): authenticated task creators are persisted in common invocation metadata and required for get, cancel, subscribe, and resume across JSON-RPC and HTTP+JSON; unknown and cross-principal references return the same sanitized task-not-found response, with deterministic transport/security coverage.

### Changed

- Architecture, contributor, CTK, and README documentation now matches the
  shipped bounded A2A Task/async/streaming profile and accepted sandbox
  backends; historical/deferred scope remains explicit.
- Verification records now reflect the current root suite result of 652 passed,
  11 skipped, and 90.41% exact coverage.
- A2A v0.3 discovery/method/Part compatibility assumptions were removed. The bounded inbound profile now targets A2A release `1.0.1` and advertises protocol version `1.0` only for implemented behavior.
- The active A2A roadmap now treats persistent A2A Tasks as a projection over common OWA invocation/`ExecutionHandle` state rather than a second workflow or persistence engine.
- A2A streaming/resubscription reuses common lifecycle/event infrastructure without exposing engine-native checkpoint/stream objects.
- Authentication/authorization is moving from temporary protocol-specific credential fields to reusable named deployment security profiles. A2A inbound bearer authentication is the first adapter wired to `security.profiles` (`a2a.security_profile` replaces `auth_token`). Initial supported mechanisms are `bearer`, `api_key`, `oauth2_client_credentials`, and `mtls`.
- The remaining ad-hoc credential surfaces were removed: external-catalog authentication now resolves only through `authentication.security_profile` (dropping `bearer_token_env`/`basic_username_env`/`basic_password_env`), and ambient outbound protocol credentials (`OWA_BEARER_TOKEN_ENV`, `OWA_BASIC_USERNAME_ENV`, `OWA_BASIC_PASSWORD_ENV`) were replaced by `protocols.security_profile` (`SECURITY-6`).
- A2A skill routing and per-principal skill/action authorization are implemented; skills and per-principal authorization are shipped capability rather than backlog.
- Rate limiting, concurrency, burst/admission, and future circuit policy are explicitly separated into deployment traffic policy rather than being folded into identity/security configuration.
- `run.container` admits the deployment-enabled Kubernetes sandbox backend with its own exact-digest allowlist.
- Disposable OpenShift 4.22.1 acceptance now verifies restricted-v2 SCC injection, arbitrary-UID execution, restricted security contexts, namespace-scoped RBAC, network denial, and cleanup for the Kubernetes sandbox backend.
- Kubernetes sandbox Jobs run as numeric non-root `65532:65532`; deadline failures surface `sandbox_timeout`; runtime execution payloads use an explicit JSON content type.

### Fixed

- The A2A Agent Card uses deployment-configured `a2a.public_base_url` rather than deriving public identity from the inbound request, which is incorrect behind reverse proxies.
- Runtime versioning is single-sourced and checked against package versions in CI/release workflows.
- Project/backlog/A2A documentation now reflects the shipped bounded A2A v1 boundary instead of the older state where inbound A2A was still described as deferred.

### Current deferred scope

- The full bounded inbound A2A profile is implemented: Task projection with get/cancel, deployment-declared skills, per-principal authorization, waiting/input-required + `returnImmediately` async behavior, resuming sends, and bounded streaming/resubscription. Push notifications and a broad conformance claim remain deferred.
- A2A push notifications remain intentionally deferred until an outbound callback trust/security model exists.
- A broad/full A2A conformance claim remains deferred until Task/streaming/interoperability gates are green.
- Microsoft Agent Framework remains an optional CI-covered adapter, not a production image/release target.
- Multi-tenancy and delegated-user identity/token exchange/consent inside OWA remain out of current scope.

## [0.1.0] - 2026-08-28

First formal release: published from the verified `main` head with exact-version, minor-series, `latest`, and source-SHA image tags on GHCR and Docker Hub.

### Added

- Configuration-driven Open Workflow 1.0.3 runtime with interchangeable ADK and LangGraph engines, portable execution plans derived internally, and a generated default workflow for every invocation.
- Knowledge indexing/retrieval with local FastEmbed/ONNX embeddings, memory, session, checkpoint, schedule, and durable approval state behind common stores with SQLite reference and PostgreSQL extras.
- Durable human-in-the-loop approvals: request/decision state persisted separately, bearer-authorized and idempotent operator decisions, protected inbox reads, and replay through standard `listen` semantics after restart.
- Scheduler with `schedule.after`/`schedule.every` persistence, restart reclaim, and at-least-once semantics; local sub-workflows through deployment-configured `workflow.catalog`.
- Bounded lifecycle CloudEvents 1.0 JSON snapshots and a bounded lifecycle SSE endpoint advertised through `features.lifecycleStreaming`.
- Secure external catalog resolution: deployment-controlled alias/host/endpoint policy, HTTPS/TLS enforcement, bounded streaming fetches, no redirects, environment-only authentication, semantic-version references, optional/required SHA-256 pins, isolated cache/revalidation, and connection-level DNS-rebinding resistance.
- Internal sandbox for executable workflow operations as a controlled execution boundary (dedicated workspace, bounded environment/output/time), shared by both engines through the common `SandboxManager` contract.
- External sandbox backends: deployment-selected Docker backend with a restricted Unix-socket controller, approved-image policy, and fail-closed `run.container`; Kubernetes/OpenShift controller boundary with deployment-owned namespace/ServiceAccount/network-policy controls.
- Bounded protocol clients (HTTP/MCP/A2A/OpenAPI) with timeouts, TLS verification, response-size limits, redirect policy, and authentication abstraction.
- Microsoft Agent Framework native adapter as an optional third engine package (not yet a production image/release target).
- Restricted Docker and Kubernetes sandbox-controller packages with digest-pinned images published through the release pipeline (Trivy-scanned, provenance-attested) and a `compose.sandbox.yaml` reference wiring.
- Knowledge manifest entries record an index timestamp, real parser identity, and chunking algorithm identity, with automatic migration for existing databases.
- Reference Kubernetes/OpenShift runtime manifests under `deploy/`, validated in CI with kubeconform; HEALTHCHECK/STOPSIGNAL on runtime images and Compose services.
- Continuous image publication to GHCR and Docker Hub from green `main`, with exact-version/minor-series/`latest`/source-SHA tags on tagged releases plus OCI SBOM/provenance metadata and GHCR build-provenance attestations.
- Scheduled dependency vulnerability scanning (`pip-audit` over every locked environment), a Trivy image scan gate between build and push in the release workflow, digest-pinned base images, and Dependabot updates for `uv.lock`, GitHub Actions, and Docker base images.

### Changed

- The Python floor is `>=3.12` for every package.
- LiteLLM was bumped from 1.80.5 to 1.98.0, clearing the identified fixable advisories and restoring compatibility with the exact `pydantic` pin.

### Fixed

- Docker builds copy package metadata files required by wheel builds, and `.gitattributes` forces LF for shell scripts so images build from Windows checkouts.

### Security

- Hardened image acceptance: arbitrary-UID/read-only-root execution, 2 GiB size gate, health/readiness checks, and genuine stop/restart/resume verification for both production engines.
- Policy, cancellation, timeout, output-bound, cleanup, and restart/ambiguous-failure coverage for sandbox execution across engines and controllers.
