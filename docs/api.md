# HTTP API Guide

Open Workflow Agent exposes an engine-neutral HTTP API. Clients do not need ADK run IDs, LangGraph thread IDs, or checkpoint IDs.

Examples below use `http://localhost:8080`.

## Health

```http
GET /health/live
GET /health/ready
```

Liveness returns `{"status":"ok"}`. Readiness returns HTTP `503` with `{"status":"not_ready"}` until runtime initialization is complete.

## Metrics

```http
GET /metrics
```

The endpoint returns Prometheus text format `0.0.4`. It exposes bounded, runtime-local
metric families for workflow starts/completions and latency, active invocations, task
events and terminal task latency, sandbox executions, HTTP requests/errors (including
the A2A surface), traffic policy admissions/rejections, scheduler jobs, and pending
approvals. Task duration is reported by engine and terminal outcome only; identifiers
and workflow data are not metric labels.

`/metrics` is outside the `/v1/*` API authentication profile. Deployments that expose
it beyond a trusted monitoring network must protect it at the edge or through the
monitoring plane.

## Capabilities

```http
GET /v1/capabilities
```

Use this endpoint to discover the selected engine and supported portable/optional features. Optional capabilities are fail-closed and must not be assumed across engines or deployments.

Relevant common blocks include:

- `features.approvals`
- `features.catalogs`
- `features.sandbox`
- `features.lifecycleStreaming`
- `features.a2a`

When A2A is enabled with the current bounded Task profile, the A2A block includes the pinned release/protocol version and advertises `GetTask`/`CancelTask` plus the bounded `SendStreamingMessage`/`SubscribeToTask` operations. Push notifications remain disabled.

## OpenAPI schema

The runtime serves the generated schema at:

```http
GET /openapi.json
```

The versioned default-profile artifact is checked in at
[`docs/openapi.json`](openapi.json). It covers the stable core HTTP surface,
including health, metrics, invocation, events, approvals, and scheduling routes.
Optional A2A wire routes remain documented separately because they are mounted
only when `a2a.enabled` is true.

## Invoke a workflow

```http
POST /v1/invoke
Content-Type: application/json
```

```json
{
  "user_id": "u123",
  "session_id": "s456",
  "input": {"question": "How can I renew my license?"}
}
```

Only `input` is normally needed. `user_id` and `session_id` are optional correlation/application identifiers; `user_id` does not authenticate a caller.

Successful response shape:

```json
{
  "invocation_id": "...",
  "session_id": "...",
  "status": "completed",
  "output": {}
}
```

Common lifecycle states are `running`, `waiting`, `completed`, `faulted`, and `cancelled`.

A workflow that reaches a `wait` or a `listen` answers with `waiting` at once and goes on by itself when the time has passed or the event
has arrived. To get its result, watch the lifecycle events for `WorkflowCompleted` and then call `resume` with the `invocation_id`: for
a completed invocation this returns the stored `output` and runs nothing again. Before that, `resume` would wake the wait early.

## Resume an invocation

```http
POST /v1/invocations/{invocation_id}/resume
Content-Type: application/json
```

```json
{"input": {"approved": true}}
```

The runtime resolves engine-native durable state internally. Resume verifies the stored workflow fingerprint before continuing.

## Cancel an invocation

```http
POST /v1/invocations/{invocation_id}/cancel
Idempotency-Key: operation-123
```

The idempotency header is optional.

## Knowledge reload

```http
POST /v1/admin/knowledge/reload
```

## Memory tools

Long-term memory is exposed as built-in agent tools rather than as a separate
`/v1/memory` resource. It is distinct from engine checkpoint/resume state and can
be disabled with `memory.enabled: false`:

```yaml
memory:
  enabled: auto       # false | true | auto
  database: /data/memory.sqlite3
```

Tool contracts:

```text
add_memory    {"text": "...", "metadata": {"source": "..."}} -> {"id": 1}
search_memory {"query": "...", "limit": 10} -> [{"id": 1, "text": "...", "metadata": {}, "created": ...}]
delete_memory {"id": 1} -> {"deleted": true}
```

`text` is required for `add_memory`; `metadata` must be an object. `search_memory`
accepts a limit from 1 through 100, and `delete_memory` requires an integer id.

## Native memory recovery controls

When configured, the opt-in LangGraph [native memory profile](native-memory.md)
also exposes original-owner controls for a workflow's durable write intents:

```http
GET /v1/invocations/{invocation_id}/memory-writes
POST /v1/invocations/{invocation_id}/memory-writes/{operation_id}/resolve
```

Inspection requires `memory.inspect` and returns bounded common metadata without
record values, provider paths or SDK IDs. Resolution requires `memory.resolve`
under original invocation authority, a retained `request_digest` and an
`Idempotency-Key`. Choose `complete` with matching native proof or
`abandon_unknown` with `acknowledge_unknown: true` when native proof is absent.
The immutable decision never repeats SDK writes. Then use normal invocation
resume. Abandonment faults with outcome `unknown`; it does not establish that
execution never happened. Terminal invocations can acknowledge an identical
existing decision but cannot create a first one or reopen execution. Controls
are absent without native bindings. See the linked profile for exact requests,
permissions, recovery semantics and current qualification limits.

## Native data observations

The opt-in LangGraph [native stream profile](native-streams.md) adds
`GET /v1/invocations/{invocation_id}/stream` for explicitly declared workflows.
It requires authenticated original ownership and `invocations.stream`; it
projects task data, not the internal execution plan or checkpoint state.
Modes are `values`, `updates` or `all`. Responses and replay are bounded;
`Last-Event-ID` selects the retained following interval in the same worker.
HTTP 409 means replay/observations are unavailable; HTTP 429 means consumer
capacity is exhausted. Reads and disconnects never dispatch, resume or cancel
a workflow. This data-bearing permission is separate from `events.read` on
sanitized lifecycle diagnostics. See the linked profile for limits, examples,
expiry, waiting/resume and restart behavior.

## Native state/history views

The opt-in LangGraph [state-read profile](native-state.md) adds original-owner
`GET /v1/invocations/{invocation_id}/state` and `/states` endpoints. Both need
`state.inspect` under current and retained original authority and an exact
required workflow declaration. A state `reference` selects one checkpoint;
history `limit`/`before` select a bounded newest-first page. Opaque references
survive process restart while retained native state remains available.

These data-bearing views expose task data, declared channel values and public
root visits/lineage. They use existing read-only native storage, never initialize
or migrate it, and always report continuation as not inspected. Reads cannot
dispatch, update, resume, replay or branch a workflow. Unknown/out-of-window
states and excessive payloads return HTTP 409; full read capacity returns 429.
See the linked guide for byte/window/deadline bounds and current acceptance.

## Scheduling

Scheduling uses durable, fenced claims over the configured common SQLite or
PostgreSQL store. The schedule rule comes from the Open Workflow definition;
the API request supplies invocation input. `/v1/capabilities` reports the
supported profile for the active backend.

`every` retains nominal cadence and permits overlapping invocations within the
configured concurrency limit. `after` repeats following successful completion
plus its delay and stops after fault or cancellation. `cron` accepts the bounded
five-field calendar profile; bootstrap `execution_timing.timezone` defaults to
UTC and accepts IANA zones. Missed occurrences retain their nominal slots and
are delivered in bounded batches. `on` creates a separate invocation for each
completed event-selection cycle and requires the embedded event store; memory
and arbitrary custom buses reject event schedule creation.

Schedule ownership is fenced across workers sharing the tested common store.
The default deployment retains one container. General workflow migration,
external event transports and broader deployment scale-out have their own
acceptance gates.

Create a schedule:

```http
POST /v1/schedules
Content-Type: application/json
Idempotency-Key: schedule-create-1
```

```json
{"input": {"source": "scheduler"}}
```

The response contains the durable `schedule_id`, workflow identity/fingerprint,
`kind`, `status`, and the UTC `next_run_at` timestamp. Reusing the same
`Idempotency-Key` returns the original schedule instead of creating a duplicate.

Inspect or cancel a schedule:

```http
GET  /v1/schedules/{schedule_id}
POST /v1/schedules/{schedule_id}/cancel
Idempotency-Key: schedule-cancel-1
```

Schedule states are `active`, `completed`, `cancelled`, and `faulted`. Cancellation
is idempotent for an already terminal schedule; unknown ids return the normalized
`schedule_not_found` error.

## Events

Publish:

```http
POST /v1/events
Content-Type: application/json
```

```json
{
  "event": {
    "id": "event-1",
    "source": "urn:example:client",
    "type": "example.event",
    "data": {"value": 1}
  }
}
```

The response is the normalized event envelope with `id`, `source`, `type`, and
RFC 3339 `time` fields. Generic event delivery is process-local/non-durable and is
not a durable broker or approval queue.

Lifecycle snapshot:

```http
GET /v1/events/lifecycle?limit=100
```

Media type:

```text
application/cloudevents-batch+json
```

Lifecycle SSE:

```http
GET /v1/events/lifecycle/stream
```

Supported bounded controls:

```text
max_events       default 100 (1-1000)
max_bytes        default 1048576
 timeout_seconds default 30 (0-300]
queue_size       default 64 (1-1000)
Last-Event-ID    optional replay cursor
```

This stream carries common lifecycle events only. It is not general output/token streaming and is not itself an A2A binding.

When `observability.history.enabled` is selected, snapshot and `Last-Event-ID`
replay use bounded persistent diagnostic history. Capabilities report
`ordering=commit_order_in_shared_history` and
`replay=bounded_durable_history_by_last_event_id`. Other processes using the same
history store become visible through bounded polling. A retained cursor replays
only newer records; an expired or unknown cursor returns 409. Retention overtaking
a live observer, or unread records exceeding its queue bound, ends that stream
with `backpressure`. The existing `events.read` policy guards both endpoints.
History does not certify native resume readiness or authorize workflow actions.

### Lifecycle events of the specification

With `observability.specification_events: true` both endpoints also offer the events that Open Workflow 1.0.3 defines.
They are off by default, and the common events above do not change.

```http
GET /v1/events/lifecycle?form=specification
GET /v1/events/lifecycle/stream?form=specification
```

```json
{
  "specversion": "1.0", "id": "7c73…", "source": "urn:open-workflow-agent:lifecycle",
  "type": "io.serverlessworkflow.task.faulted.v1", "subject": "<invocation ID>", "time": "2026-12-26T21:09:43.000179Z",
  "datacontenttype": "application/json",
  "data": {
    "workflow": "order-<invocation ID>.shop", "task": "/do/0/pay", "faultedAt": "2026-12-26T21:09:43.000179Z",
    "error": { "type": "https://serverlessworkflow.io/spec/1.0.0/errors/timeout", "status": 408, "instance": "/do/0/pay" }
  }
}
```

| Events | When |
| --- | --- |
| `workflow.started`, `.completed`, `.faulted`, `.cancelled` | A run or a workflow that it started begins or ends. |
| `task.created`, `.started`, `.completed`, `.faulted`, `.cancelled` | A task begins or ends. It is created when its turn comes, so the first two come together. |
| `task.retried` | A task that failed is about to run again. |
| `workflow.correlation-started`, `.correlation-completed` | A `listen` task starts to look for events, and has what it needs. |

- The name of a run is `<workflow name>-<invocation ID>.<namespace>`.
- An error has the `type`, `status` and `instance` that `catch` sees. A `type` that is missing or longer than 2048
  characters is `…/errors/runtime`, and a `status` that is no whole number is 500. The type comes from the workflow: do not put data into it.
- The optional `output`, `correlationKeys`, `title` and `detail` are left out, because they can hold data.
- `suspended` and `resumed` never come, because a run cannot be suspended. A run that waits is not suspended. The
  optional `status-changed` events are not offered; the common events tell when a run waits.
- A run that goes on after a wait or a restart comes to its unfinished tasks again. Such an event has the ID that it
  had before, so a receiver can ignore it. `workflow.started` also keeps its time.
- The last 1000 events are kept in the process, also with `observability.history`. After a restart the list is empty.
  An event of one form is no `Last-Event-ID` for the other.
- If another process cancels a run that began while this was off, no event tells that, because the namespace is not known.

If it is off, `form=specification` gives 404 with `specification_events_disabled`. Capabilities show the event types
under `features.lifecycleStreaming.specificationEvents` only if it is on.

With `observability.tracing.enabled`, lifecycle CloudEvents emitted inside a
common invocation/task scope include the optional top-level `traceparent`
extension. Retained events and SSE replay preserve its original value.
`features.tracing` reports the selected generated-version-00 profile, optional
HTTP propagation and the absence of incoming context, durable spans or an
exporter. Incoming API trace headers do not select identity or authority. The
authorized invocation recovery diagnostic adds a stable invocation trace link
when enabled and verified definition/runtime profile digests when available.
These projections disclose no original input or native payload and never prove
native resume readiness.

The transport-neutral rules for event identity, schema evolution, idempotency,
replay, security, and any future AsyncAPI binding are documented in the [event
integration readiness plan](event-integration-readiness.md). The current API
does not imply durable broker delivery or exactly-once processing.

## Approvals (human-in-the-loop)

Durable approval state is disabled until configured:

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

Operator authorization resolves the named bearer security profile at request time;
credentials are never supplied in workflow payloads or ordinary configuration files.
Operator endpoints:

```http
GET  /v1/approvals?status=pending&limit=100
GET  /v1/approvals/{approval_id}
POST /v1/approvals/{approval_id}/decision
```

Authorization requires:

```text
Authorization: Bearer <token from the referenced security profile>
X-Operator-Id: <operator identity>
```

List filters support `pending`, `approved`, `rejected`, or `expired`, with a limit
from 1 through 1000. A decision request has this shape:

```json
{"decision": "approved", "value": {"ticket": "CHG-2"}}
```

`decision` must be `approved` or `rejected`; `value` is optional. Supply
`Idempotency-Key` on the decision endpoint when the caller needs replay-safe
operator actions. Responses contain the durable approval record, including its
status, request event, timestamps, and decision/operator fields when present.

A terminal decision persists and replays through the normal workflow `listen` path after restart.

## Inbound A2A (optional, bounded)

OWA can expose itself as an A2A server. The current implementation pins A2A maintenance release **1.0.1** and advertises protocol version **1.0**. Wire behavior follows the official A2A Project definitions at `a2a-protocol.org`.

A2A is disabled by default.

Inbound A2A authentication references a named security profile instead of an inline token:

```yaml
security:
  profiles:
    partner-agent:
      type: bearer
      token:
        from_env: A2A_PARTNER_TOKEN

a2a:
  enabled: true
  transport: jsonrpc        # jsonrpc | http_json
  path: /a2a
  agent_name: Open Workflow Agent
  public_base_url: https://agents.example.com
  security_profile: partner-agent
  skills:
    - id: residence-renewal
      workflow: residence-renewal   # workflow registered via workflow.catalog
  max_message_chars: 100000
```

`a2a.security_profile` must name an entry in `security.profiles` of type `bearer`; the runtime rejects the configuration at startup otherwise. Inbound A2A authentication uses bearer tokens; outbound protocol adapters additionally support API keys, OAuth2 client credentials, and mTLS.

Per-principal authorization is enforced through `a2a.authorization` rules. The authenticated principal comes from the profile's declared `principal`/`roles`/`scopes`/`audience` attributes, and each operation is checked against the policy vocabulary:

```text
message.send  on skill:<id>   (skill:workflow for the implicit skill)
tasks.get      on tasks
tasks.cancel   on tasks
```

First matching rule allows; no match denies with HTTP `403` (`"forbidden"`).
Without a policy, all authenticated operations are allowed. Declaring an
authorization policy without a security profile fails at startup.

Authenticated A2A tasks are creator-bound. The common invocation metadata
stores the profile principal identity as `owner_principal`; `GetTask`,
`CancelTask`, `SubscribeToTask`, and a resuming `SendMessage` require that same
identity after action authorization. Cross-principal and unknown task ids are
deliberately indistinguishable: JSON-RPC returns `-32001` (`task not found`) and
HTTP+JSON returns `404` with the same sanitized error body. Ownerless internal
handles are usable through A2A only when authentication is disabled, which is
the trusted single-principal mode.

Declared skills are advertised on the Agent Card and selected by clients
through `message.metadata.skillId`; routing is deployment-owned and unknown
or ambiguous names fail closed (`A2A-3`).

### Discovery

```http
GET /.well-known/agent-card.json
```

The card uses `supportedInterfaces[]` and advertises protocol version `1.0`:

```json
{
  "url": "https://agents.example.com/a2a",
  "protocolBinding": "JSONRPC",
  "protocolVersion": "1.0"
}
```

OWA does not expose the old A2A wire discovery paths `/a2a/agent.json` or `/.well-known/agent.json`.

### JSON-RPC binding

With `a2a.transport: jsonrpc`, all operations use:

```http
POST /a2a
Content-Type: application/json
A2A-Version: 1.0
```

#### SendMessage

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "SendMessage",
  "params": {
    "message": {
      "role": "ROLE_USER",
      "messageId": "m-1",
      "parts": [{"text": "hello"}]
    }
  }
}
```

Blocking sends return `result.message` when the workflow completes, or
`result.task` when the workflow ends up waiting — an A2A Task in
`TASK_STATE_INPUT_REQUIRED` that clients follow with `GetTask`.

Protocol-native asynchronous behavior follows the official
`SendMessageConfiguration`. With `returnImmediately: true` the runtime starts
the invocation and returns the Task projection immediately (typically
`TASK_STATE_WORKING`); the client then follows progress with `GetTask`:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "SendMessage",
  "params": {
    "message": {"role": "ROLE_USER", "parts": [{"text": "hello"}]},
    "configuration": {"returnImmediately": true}
  }
}
```

OWA implements no other async flag.

Resuming sends carry the existing `message.taskId`: a task in
`TASK_STATE_INPUT_REQUIRED` is resumed through the common resume contract
using the message text as input. Unknown or cross-principal task references return `-32001`
(`task_not_found`); terminal or non-waiting tasks are rejected with a
sanitized `task is not accepting input` error. HTTP+JSON maps these to
`404` and `409` respectively.

#### SendStreamingMessage / SubscribeToTask

`SendStreamingMessage` takes the same `params` as `SendMessage` and answers
with `text/event-stream`: an initial Task frame, then official
`statusUpdate`/`artifactUpdate` frames translated from common lifecycle
events, closing at the first terminal state. `SubscribeToTask` takes
`params.id` and streams the same frames for an existing task (a terminal task
yields only its projection). Over HTTP+JSON the routes are
`POST /a2a/message:stream` and `POST /a2a/tasks/{id}:subscribe`.

Streams are bounded — event count, byte size, and duration — and a client
that needs more simply re-subscribes. Disconnecting a stream never cancels
the underlying invocation. Unknown or cross-principal resubscription targets return `-32001`;
resubscription requires the same `tasks.get` authorization as `GetTask`.

#### GetTask

```json
{
  "jsonrpc": "2.0",
  "id": "task-read-1",
  "method": "GetTask",
  "params": {"id": "<invocation-id>"}
}
```

The A2A Task id is the OWA `invocation_id`; `contextId` is the common `session_id`. Engine-native references are never returned.

#### CancelTask

```json
{
  "jsonrpc": "2.0",
  "id": "task-cancel-1",
  "method": "CancelTask",
  "params": {"id": "<invocation-id>"}
}
```

Cancellation is routed through the common engine cancellation API. A terminal completed/faulted/cancelled invocation is not cancelable.

Official bounded JSON-RPC mappings used by OWA:

```text
Task not found       -32001
Task not cancelable  -32002
```

### HTTP+JSON binding

With `a2a.transport: http_json`, use media type:

```text
application/a2a+json
```

Send:

```http
POST /a2a/message:send
A2A-Version: 1.0
Content-Type: application/a2a+json
```

The body is the same A2A `SendMessageRequest` object as the JSON-RPC `params`
(message plus optional `configuration.returnImmediately`), and responses carry
the same `message`/`task` bodies described for JSON-RPC above.

Get a Task:

```http
GET /a2a/tasks/{task_id}
A2A-Version: 1.0
```

Cancel a Task:

```http
POST /a2a/tasks/{task_id}:cancel
A2A-Version: 1.0
```

Missing or cross-principal Tasks return HTTP `404`; non-cancelable Tasks return HTTP `400`.

Stream and resubscribe use the same semantics as the JSON-RPC
`SendStreamingMessage`/`SubscribeToTask` operations:

```http
POST /a2a/message:stream
POST /a2a/tasks/{task_id}:subscribe
A2A-Version: 1.0
```

Both answer `text/event-stream` and are bounded like every other stream.

### Task projection

OWA does not maintain a second A2A persistence engine. Task state is projected from common invocation state:

| Common invocation | A2A Task state |
| --- | --- |
| `running` | `TASK_STATE_WORKING` |
| `waiting` | `TASK_STATE_INPUT_REQUIRED` |
| `completed` | `TASK_STATE_COMPLETED` |
| `faulted` | `TASK_STATE_FAILED` |
| `cancelled` | `TASK_STATE_CANCELED` |

Completed output becomes a bounded Task Artifact:

- strings -> `text` Part;
- JSON-compatible objects -> `data` Part;
- bytes -> base64 `raw` Part.

Waiting/failure status messages include Task/context identifiers. Failure output exposes only a sanitized common error code.

### Open Workflow calls vs A2A wire methods

Open Workflow 1.0.3 defines schema-level A2A call values such as `message/send`, `tasks/get`, and `tasks/cancel`. OWA preserves that official workflow schema and translates those values at the runtime protocol boundary to `SendMessage`, `GetTask`, and `CancelTask`.

Therefore `message/send` may validly appear in an **Open Workflow document**, while the external A2A JSON-RPC endpoint still rejects it as a wire method.

### Current A2A capability boundary

```text
Agent Card discovery          implemented
SendMessage                   implemented
Task projection               implemented
GetTask                       implemented
CancelTask                    implemented
per-principal authorization   implemented (a2a.authorization)
multi-skill routing           implemented (a2a.skills)
returnImmediately async       implemented
waiting/resume A2A mapping    implemented over the common resume contract
streaming/resubscription      implemented (bounded SSE, A2A-7)
push notifications            deferred
full conformance claim        not claimed
```

See [a2a-streaming-evaluation.md](a2a-streaming-evaluation.md), [protocol-baselines.md](protocol-baselines.md), and [protocol-security-decisions.md](protocol-security-decisions.md).

## Error format

Common runtime errors use:

```json
{
  "error": {
    "code": "...",
    "message": "...",
    "details": {}
  }
}
```

Validation errors return `422`. Oversized bounded requests return `413` with `request_too_large`.

A2A transport errors follow the bounded A2A binding-specific response/error shape rather than the ordinary OWA `/v1/*` envelope.

## Security notes

`user_id` is correlation data, not an authenticated principal.

Framework-neutral named-security primitives now exist for:

```text
bearer
api_key
oauth2_client_credentials
mtls
```

They use deployment environment references for sensitive values and hide rejected validation inputs. Runtime configuration/protocol adapter integration remains active work.

Authorization vocabulary is standardized as principal/identity, role, scope, permission/action, resource, and audience. Traffic rate/concurrency policy remains a separate concern.

Treat workflow files as trusted deployment artifacts and invocation/event input as untrusted data. Workflows must not contain raw credentials.
