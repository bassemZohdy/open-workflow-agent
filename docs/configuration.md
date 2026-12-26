# Configuration Reference

Open Workflow Agent uses strict YAML configuration with `OWA__...` environment-variable overrides. Unknown properties are rejected. Runtime configuration is external to the published image, so changing models, workflows, knowledge, persistence, tools, protocol endpoints, or deployment policy does not require rebuilding the image.

Configuration precedence is:

```text
built-in defaults < YAML file < environment variables
```

The default bootstrap YAML path is `/config/agent.yaml`; override it with `OWA_CONFIG_FILE`. See [embedded defaults and workflow/bootstrap ownership](embedded-bootstrap.md). No file selects the local fake model and generated agent workflow in the staged source build. Validation errors omit rejected input values and YAML source.

## Environment overrides

Nested YAML fields map to `OWA__A__B` variables:

```yaml
server:
  port: 8080
model:
  name: fake/default
```

```bash
OWA__SERVER__PORT=8080
OWA__MODEL__NAME=fake/default
```

Environment values are parsed as YAML scalars/objects. YAML values themselves are not environment templates; `${NAME}` is not expanded automatically.

## Current runtime configuration

The currently implemented runtime accepts these main blocks:

```yaml
agent:
  name: default
  instruction: You are a helpful assistant.
  tools: []

model:
  provider: litellm
  name: provider/model
  temperature: 0.0
  options: {}

workflow:
  path: null
  definition: null
  catalog: []
  external_catalogs: {}

knowledge:
  path: /knowledge
  database: /data/knowledge.sqlite3
  reload:
    mode: startup
    interval_seconds: 30.0

embedding:
  provider: fastembed
  model: sentence-transformers/all-MiniLM-L6-v2
  revision: ea78891063587eb050ed4166b20062eaf978037c

memory:
  enabled: auto
  database: /data/memory.sqlite3

persistence:
  datasource: null
  database: /data/runtime.sqlite3

approvals:
  enabled: false
  operator_security_profile: null

a2a:
  enabled: false
  transport: jsonrpc
  path: /a2a
  agent_name: Open Workflow Agent
  agent_description: Configuration-driven Open Workflow runtime over A2A.
  agent_version: 0.2.0
  public_base_url: null
  max_message_chars: 100000

protocols:
  security_profile: null

security:
  profiles: {}

sandbox:
  enabled: false
  backend: internal
  allow_shell: false
  script_runtimes: [python] # optional JavaScript candidate: [python, javascript]
  timeout_seconds: 30.0
  max_input_bytes: 1048576
  max_output_bytes: 1048576
  max_workspace_bytes: 33554432
  workspace_root: /tmp/owa-sandbox
  inherited_environment: []
  secret_environment: []
  cpu_seconds: 30
  memory_bytes: 536870912
  file_size_bytes: 33554432
  process_count: 64
  docker:
    controller_socket: /run/owa-sandbox/controller.sock
    allowed_images: []
    require_digest: true
    run_as_user: 65532:65532
    network: denied
  kubernetes:
    controller_url: http://127.0.0.1:8090
    allowed_images: []
    require_digest: true
    platform: kubernetes
    network: denied
    network_policy_enforced: false
    process_limit_enforced: false
    secret_name: null
    secret_keys: []

tools: []

server:
  host: 0.0.0.0
  port: 8080
  max_request_bytes: 1048576
  security_headers:
    enabled: true
    content_type_options: nosniff
    frame_options: DENY
    content_security_policy: "default-src 'none'"
    hsts_enabled: true
    hsts_max_age_seconds: 31536000
    hsts_include_subdomains: true
    hsts_preload: false

observability:
  log_level: INFO
```

## Metrics endpoint

The runtime always exposes `GET /metrics` in Prometheus text format. Metrics are
in-process and reset when the runtime restarts; no additional configuration or
third-party metrics service is required. Protect the endpoint at the deployment edge
when it is reachable outside a trusted monitoring network.
Task latency is observed for completed, faulted, and cancelled tasks, using only the
engine and terminal outcome as labels. Invocation, session, task, and operation IDs,
workflow input, and error details are not included in metric labels.

### Knowledge reload modes

`knowledge.reload.mode` controls when mounted documents are indexed:

- `startup` (default) indexes before readiness is announced;
- `manual` indexes only when `POST /v1/admin/knowledge/reload` is called;
- `watch` performs bounded periodic reloads and retries after transient failures.

For watch mode, the runtime keeps only safe operational metadata: the last reload
timestamp, success state, error type, failure count, and whether the watcher is alive.
Document paths, contents, provider messages, and credentials are not retained in
health output or logs. A failed watch reload leaves the existing index available but
reports the knowledge readiness check as `degraded:reload_failed` until a later
reload succeeds.

### Pre-release security migration note

The old single A2A bearer field (`a2a.auth_token`) has been removed. OWA has no backward-compatibility commitment before the product contract stabilizes, so it was replaced rather than preserved as an alias once the shared security-profile implementation landed.

The same policy removed the remaining ad-hoc credential surfaces: external-catalog authentication (`bearer_token_env`, `basic_username_env`, `basic_password_env`) and the ambient outbound protocol credentials (`OWA_BEARER_TOKEN_ENV`, `OWA_BASIC_USERNAME_ENV`, `OWA_BASIC_PASSWORD_ENV`) are gone. All protocol, catalog, tool, and approval credentials now resolve exclusively through named `security.profiles`.

The target schema is defined in [protocol-security-decisions.md](protocol-security-decisions.md). Profile definitions (`security.profiles`, `type`, `token`), A2A bearer authentication (`a2a.security_profile`), and per-principal A2A authorization (`a2a.authorization`) are implemented and strict-parsed today; verified implementation status is recorded in `PROJECT.md`.

## Staged execution authorization

S3-06 is authored work awaiting qualification. The deployment-only
`execution_authorization` profile defaults to `enabled: false`; it does not add
workflow DSL fields. Actual named ingress identity is retained independently of
whether per-action policy is enabled. Caller correlation labels grant no authority.

| Setting | Authored default / scope |
| --- | --- |
| `enabled` | `false`; action decisions and outcome seals require the originally admitted opt-in profile. |
| `id`, `version` | `default`, `1`; bounded deployment policy references. |
| `policy.rules` | Existing exact action/resource, role, scope and audience vocabulary; an enabled empty rule set permits no actions. |
| `max_business_receipt_bytes` | 67,108,864 bytes maximum, configurable down to 1,024; a separate bound for opt-in business audit evidence. |

Original authority, policy and audit bounds are pinned for continuation. Turning off
current policy cannot downgrade previously protected history. The disabled profile
retains legacy first-owner outcome semantics; existing source and gRPC ownership
fences remain independently enforced. Oversize results after dispatch must retain
uncertainty and prevent automatic resend. Policy records have separate smaller
bounds. See [scope and required security evidence](s3-06-identity-security-acceptance.md)
before treating this staged profile as delivered.

## Shared security profiles

Authentication and authorization are deployment/runtime configuration. The shared schema intentionally supports only the most common interoperable mechanisms:

```text
bearer
api_key
oauth2_client_credentials
mtls
```

Implemented today — profile definition, A2A bearer authentication, and per-principal A2A authorization:

```yaml
security:
  profiles:
    partner-agent:
      type: bearer
      token:
        from_env: A2A_PARTNER_TOKEN
      principal: partner-client
      roles: [partners]

a2a:
  security_profile: partner-agent
  authorization:
    rules:
      - actions: [message.send]
        resources: [skill:workflow]
        roles: [partners]
      - actions: [tasks.get, tasks.cancel]
        resources: [tasks]
  skills: []
```

`a2a.security_profile` must reference a `bearer`-type profile; the runtime rejects the configuration at startup otherwise (unknown profile name, or a non-bearer profile type). The profile's `principal`, `roles`, `scopes`, and `audience` attributes become the authenticated principal for every request that presents the profile's token.

`a2a.authorization` holds explicit allow rules evaluated against that principal per operation:

- `message.send` on `skill:<id>` — SendMessage, where `<id>` is the client-selected skill id (`skill:workflow` for the implicit single-workflow skill);
- `tasks.get` on `tasks` — GetTask;
- `tasks.cancel` on `tasks` — CancelTask.

A rule matches when the action and resource match (exact value or `*`), and every declared `roles`, `scopes`, and `audience` requirement is satisfied by the principal. First matching rule allows; no match denies with HTTP 403. Declaring an authorization policy without a security profile is rejected at startup — authorization without authenticated principals is not supported. Agent Card discovery is authentication-gated but not policy-gated, because clients need the card to discover the interface.

Task access has an additional object-level boundary. A task created through authenticated A2A traffic persists the authenticated profile identity as its common `owner_principal`. `GetTask`, `CancelTask`, `SubscribeToTask`, and a resuming `SendMessage` require the same identity after the action rule passes. An unknown task and a task owned by another principal both return the sanitized task-not-found response (JSON-RPC `-32001`, HTTP+JSON `404`) so task existence is not disclosed. Ownerless handles are accepted through A2A only when authentication is disabled, which is the trusted single-principal deployment mode; authenticated deployments cannot use ownerless internal invocation ids as A2A object references.

The standard authorization vocabulary is:

- `principal` / identity — authenticated caller, service, or agent;
- `role` — named grouping of permissions;
- `scope` — credential/delegation authority, especially OAuth2;
- `permission` / `action` — concrete allowed operation;
- `resource` — target skill, workflow, API, or object;
- `audience` — intended token/service recipient.

Roles and scopes are intentionally distinct concepts.

Secrets must be referenced from deployment-owned secret/environment mechanisms and must never be serialized into workflows, plans, capabilities, Agent Cards, lifecycle events, A2A Tasks/artifacts, logs, or persisted invocation metadata.

Enterprise federation, token exchange, delegated-user identity, and consent remain identity-platform concerns and are deferred until a concrete requirement exists. OWA must not become an identity provider.

## Traffic policy — separate concern

Traffic management is deliberately separate from security profiles. The deployment-controlled `traffic_policy` block supports global limits plus optional endpoint and authenticated-principal scopes:

```yaml
traffic_policy:
  enabled: true
  rate_limit:
    requests_per_second: 50
    burst: 100
  concurrency_limit:
    max_concurrent: 100
  endpoint_limits:
    - path_prefix: /v1/invoke
      concurrency_limit:
        max_concurrent: 20
  principal_limits:
    - principal: partner-client
      rate_limit:
        requests_per_second: 10
        burst: 20
```

A security profile answers who the caller is and what it may do; traffic policy answers how much traffic may be admitted. Global limits apply to every HTTP request when enabled. The longest matching endpoint prefix and the authenticated principal's configured scope add further admission limits. Principal scopes use the identity declared by the named `server.api_security_profile` or `a2a.security_profile`; unauthenticated requests use no configured principal scope.

## `model`

When `model.provider` is omitted, `fake/` names select the deterministic fake adapter and other names select LiteLLM. Explicit provider selection is preserved. A missing model block selects `fake/default` in the staged source build.

For deterministic validation without a provider API:

```yaml
model:
  provider: fake
  name: fake/default
```

For real providers use the bundled LiteLLM adapter:

```yaml
model:
  provider: litellm
  name: openai/<model-name>
```

Common provider credentials remain provider-owned environment variables such as `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, and `OPENROUTER_API_KEY`. Ollama normally uses `model.options.api_base`.

Prefer deployment secrets instead of storing `api_key` directly in committed YAML.

## `workflow`

A workflow can be provided by path or inline definition. If neither is supplied, OWA generates the default one-task agent workflow.

```yaml
workflow:
  path: /config/workflow.yaml
```

External function catalogs are opt-in and deployment-trusted. Workflows may reference approved aliases, but cannot carry credentials, relax TLS/redirect/allowlist policy, execute untrusted remote scripts, or replace built-in `agent`/`llm` functions.

Supported declarative remote protocol adapters are bounded `http`, `mcp`, `a2a`, and `openapi` calls.

## `knowledge`, `embedding`, and `memory`

Mounted knowledge is indexed by the common knowledge service and exposed through `search_knowledge`. The standard images package the FastEmbed/ONNX `all-MiniLM-L6-v2` model.

Memory supports `false`, `true`, or `auto` and exposes `add_memory`, `search_memory`, and `delete_memory`. Memory is separate from engine checkpoint/resume state.

An opt-in LangGraph source build can additionally configure `memory.native`
with at most 16 unique binding IDs and collections. This requires durable
persistence and enabled original execution authorization. It installs versioned
`memory.get`, `put`, `search`, `delete` and `sweep` catalog calls and advertises
`langgraph.memory@1.0.0` only while its installed providers/handlers remain valid.
An empty list preserves default serialization and capabilities. ADK rejects
configured native bindings before starting services. See the [native memory
profile and configuration-only example](native-memory.md); this profile is not
yet in a published image.

| Binding field | Default | Bound |
| --- | --- | --- |
| `id`, `collection` | required | Unique lowercase identifiers, 1–64 characters |
| `version` | `1.0.0` | Exact supported version |
| `max_record_bytes` | 65,536 | 1–65,536; also bounds the entire search result |
| `max_records` | 1,000 | 1–10,000 live records per principal collection |
| `max_value_bytes` | 16,777,216 | 1–67,108,864 live serialized-value bytes |
| `cleanup_limit` | 32 | 1–64 expired records per logical sweep |
| `max_search_results` | 20 | 1–64 results in deterministic key order |
| `retention_seconds` | absent | Optional integer 1–31,536,000 |
| `read_timeout_seconds` | 5 | Positive finite seconds, at most 30 |

The base version supports bounded scalar equality filters. An optional binding
`semantic` block selects the separately declared [local semantic profile](native-semantic-memory.md)
and `memory.search:1.1.0`. It requires installed offline artifacts and a new
binding/empty collection; PostgreSQL additionally needs pgvector. The default
without that block advertises no semantic capability. Neither version accepts
workflow-selected namespaces/providers or merges native memory with knowledge,
agent tool memory, sessions or checkpoint state.

## `persistence`

SQLite/local:

```yaml
persistence:
  database: /data/runtime.sqlite3
```

PostgreSQL:

```yaml
persistence:
  datasource: postgresql://user:password@host:5432/database
```

Prefer injecting production datasources via `OWA__PERSISTENCE__DATASOURCE` from a deployment secret. Subsystems use isolated namespaces/tables; ADK and LangGraph keep engine-native checkpoint formats separate.

## `approvals`

Approvals are disabled by default. Operator authorization uses a named
`bearer` profile from `security.profiles`:

```yaml
security:
  profiles:
    operator:
      type: bearer
      token:
        from_env: OWA_OPERATOR_TOKEN

approvals:
  enabled: true
  operator_security_profile: operator
```

The reference is validated at startup (the profile must exist and be of type
`bearer`). The token resolves from the referenced environment variable at
request time; a missing variable fails closed with 401 and never leaks the
value. Tools (`tools[].security_profile`), external-catalog authentication
(`workflow.external_catalogs.<name>.authentication.security_profile`), and
workflow-initiated outbound protocol calls (`protocols.security_profile`)
accept `bearer` or `api_key` profile references the same way.

The `protocols.security_profile` binding applies to `callHTTP`, `callMCP`,
`callA2A`, and `callOpenAPI` protocol invocations issued from workflow
definitions; the resolved credential headers are injected at call time and are
never part of the workflow document or its persisted plan.

## `a2a`

The implemented inbound A2A boundary targets stable A2A release `1.0.1` and advertises protocol version `1.0`.

Multiple deployment-declared skills are supported: each `a2a.skills` entry
maps a skill id to an explicitly registered workflow (registered through
`workflow.catalog`; names must resolve uniquely). Clients route with
`message.metadata.skillId`; an unknown or missing skill id fails closed with
a sanitized error. Undeclared skills are never advertised.

```yaml
a2a:
  enabled: true
  transport: jsonrpc   # jsonrpc | http_json
  path: /a2a
  public_base_url: https://agents.example.com
```

Discovery is:

```text
GET /.well-known/agent-card.json
```

JSON-RPC uses `SendMessage`; HTTP+JSON uses `/a2a/message:send`. Legacy v0.3 discovery paths, `message/send`, and legacy Part forms are intentionally not retained.

Persistent A2A Tasks, Task get/cancel, multi-skill routing, async Task behavior, and streaming/resubscription are implemented in the bounded inbound profile and are advertised only through the verified capabilities for the selected deployment.

## `sandbox`

Executable workflow operations are disabled by default. All engines route execution through the common `SandboxManager`.

Backends:

- `internal` — controlled child-process execution, not hard isolation;
- `docker` — restricted external controller boundary;
- `kubernetes` — Kubernetes/OpenShift controller boundary with deployment-owned policy.

The backend request/result/interface contract remains in `sandbox/contract.py`; portable requirements/capability compatibility live in `sandbox_capabilities.py`. These are intentionally separate concepts.

The S3-04 authored, unqualified source profile adds `sandbox.script_sources`.
Each deployment-owned entry contains `profile: owa/executable-source/v1`, `id`,
`version`, literal HTTPS `uri`, `language: python`, exact UTF-8 `code` and mandatory
SHA-256 `digest`. Code is private configuration, excluded from configuration
representations; it must not contain credentials. The URI names preloaded approved
bytes and triggers no network fetch or filesystem import. Registry entries are
bounded to 32, with 1 MiB per source and 16 MiB total. Public workflows retain
`run.script.source.endpoint`, while the private plan captures the verified bytes.
Unknown or changed bindings fail admission/recovery. Imported catalog executable
sources remain unsupported. Qualification is pending in
[the acceptance record](s3-04-executable-source-acceptance.md).

## `tools`

Configured tool types are:

```text
mcp
openapi
a2a
```

Protocol clients enforce bounded HTTP behavior such as TLS verification, timeouts, redirect policy, response-size limits, endpoint validation, and host allowlists.

The common client is pinned to MCP `2026-07-28` and A2A `1.0` wire semantics. OpenAPI support remains a bounded operation adapter and must not be described as full OpenAPI 3.2 document conformance until that implementation and conformance coverage exist.

## Native state/history views

Native checkpoint views select the separate top-level `native_state: {}`
[source profile](native-state.md). It requires authenticated ingress and original
execution authorization, an exact required workflow declaration and the
`state.inspect` management action. It reads existing root SQLite/PostgreSQL
checkpoints; it does not enable mutation or create another persistence store.
The linked guide lists bounded history/page, native/response byte, concurrency
and deadline settings. The absent optional block is omitted from serialization.

## Observability

Optional data-bearing native observations use `observability.native_streams: {}`.
This selects the [declared LangGraph stream profile](native-streams.md), which
requires authenticated API ingress and original execution authorization.
Unconfigured/default serialization stays unchanged. Original owners separately
need `invocations.stream`, and workflows must require `langgraph.streams@1.0.0`.
Log, byte, frame, consumer, queue and retention bounds are deployment settings;
the linked guide lists their defaults and aggregate limits. This process-local
history is independent of diagnostic history and native checkpoints.

Lifecycle records use CloudEvents `1.0` structured JSON semantics and expose common identifiers plus sanitized error information. Engine-native checkpoint state and secrets are never part of the public lifecycle contract.

Optional diagnostic history uses the configured persistent common SQLite or
PostgreSQL database. The default lifecycle window remains process-local.

```yaml
observability:
  history:
    enabled: true
    max_events: 1000
    max_event_bytes: 65536
    max_retained_bytes: 16777216
    poll_interval_seconds: 0.05
```

The selected history retains sanitized lifecycle projections, original event IDs
and timestamps across process restarts. It contains no workflow input, output,
native checkpoint payload, or error message/details. Count and byte limits evict
oldest records in commit order. Persistent storage is required; an in-memory
datasource rejects this option. A record exceeding its bound fails with the
common `lifecycle_history_error`; it is never silently truncated. Store failures
also fail the selected history write, so an operation can have committed before
its later diagnostic emission fails. This is diagnostic history, not an atomic
business audit or execution/recovery authority. Metrics remain process-local.
The candidate and remaining qualification are recorded in
[S4-05](s4-05-observability-acceptance.md#durable-diagnostic-history-candidate--2026-10-25).

The lifecycle events that the specification defines are a second, optional form beside the common ones. See
[the API](api.md#lifecycle-events-of-the-specification) for what they hold.

```yaml
observability:
  specification_events: true
```

This adds the table `invocation_origins` to the common database. It has the namespace and the first start of each run.

Optional common execution tracing is independent of history retention:

```yaml
observability:
  tracing:
    enabled: true
    propagate_http: false
    max_spans: 1000
    max_active_spans: 1024
    max_retained_bytes: 4194304
```

The embedding application can read `services.tracing.snapshot()` for immutable
invocation/task spans and inspect `dropped_spans`/`evicted_spans`. Retention bounds
cover count and serialized UTF-8 record bytes, with a separate active-span cap;
they are not process-memory limits. Saturation drops diagnostic spans without
changing workflow execution. Spans contain UTC start time, monotonic duration,
canonical outcome/status, common invocation/fingerprint/task references and
parent correlation. They exclude bodies, prompts, credentials, exception text,
URLs and native state. An invocation span covers one owned execution segment;
`completed` means the segment returned normally, including a durable wait.
Its separate invocation status distinguishes waiting from terminal completion.

The generated version-00 `traceparent` is an optional lifecycle CloudEvents
extension. Its trace ID is stable for the common invocation identity across
service restarts; each segment/task gets a fresh span ID. Child invocations have
their own trace ID and a parent invocation trace link. History retains the
original event context; reading/replaying never generates a replacement context.
Tracing does not consume incoming trace headers, `tracestate` or baggage, and
does not provide an OpenTelemetry exporter or durable span storage. With
`propagate_http: true`, the common HTTP client adds the active generated context
when no caller `traceparent` header exists. This setting is independently false
by default. Neither trace headers nor diagnostic records grant authority.

## Recommended deployment pattern

Keep non-secret behavior in mounted YAML and inject sensitive/environment-specific values separately:

```yaml
agent:
  name: support
  instruction: Answer using approved knowledge.
model:
  provider: litellm
  name: openai/<model-name>
workflow:
  path: /config/workflow.yaml
knowledge:
  path: /knowledge
```

```bash
OPENAI_API_KEY=replace-me
OWA__PERSISTENCE__DATASOURCE='postgresql://user:password@host:5432/database'
```

Do not put API keys, passwords, bearer tokens, certificates, or private keys in workflow definitions.

See [protocol baselines](protocol-baselines.md), [protocol/security decisions](protocol-security-decisions.md), [API guide](api.md), and [deployment guide](deployment.md) for the authoritative boundaries.
