# LangGraph JavaScript foundation

This isolated package establishes a pinned Node 24 / strict TypeScript
toolchain around `@langchain/langgraph` 1.4.21. The package can parse a YAML or
JSON workflow definition and validate it against the repository's unchanged
official Open Workflow 1.0.3 schema. The loader verifies the reviewed schema
SHA-256 pin before use. A deterministic native-graph smoke test remains
separate from workflow validation.

`loadWorkflowDefinition(source)` returns a validated definition or raises a
`WorkflowDefinitionError` with a bounded diagnostic. It rejects source above
1 MiB measured as UTF-8 before parsing; this local admission bound does not
replace deployment request limits. Schema validity is only
the first admission layer; schema-valid input alone does not imply that a feature
is executable. This package does not provide the OWA Portable Profile, public
invocation identity or a production-qualified engine adapter.

`executeLiteralWorkflow(source, input, options)` is an experimental execution component.
It validates the complete official definition, derives a typed immutable private
program, and builds actual LangGraph nodes for literal `set`, inline `raise`, nested `do` and
`try`/`catch` (literal error filters, `when`, `exceptWhen` and
`retry`), `fork` tasks, also with `compete`, and jq 1.8.2
`${ }` expressions in `set` values, `switch` with jq `when` conditions and `for` loops.
Tasks support `if`, `input.from`, `output.as`, `export.as` and `timeout`. The workflow itself
supports `input.from`, `output.as` and `timeout`. Errors, retry policies and timeouts can be
defined in `use` and named where they are needed, and `call` can run the workflow's own
[functions](../../docs/s4-03-javascript-execution-acceptance.md#functions). Expressions see core's
[runtime variables](../../docs/s4-03-javascript-execution-acceptance.md#runtime-variables-and-catch-conditions)
where core provides them, and `evaluate.mode` can be
[`strict` or `loose`](../../docs/s4-03-javascript-execution-acceptance.md#strict-and-loose-mode). Each `input`, `output` and `export` also accepts a
JSON Schema (2020-12). `call: llm:1.0.0@default` and `call: agent:1.0.0@default`
run when the host passes `options.model`. The agent can use only the tools in
`options.agentTools`, and each tool must validate what the model sends it; see
[model calls](../../docs/s4-03-javascript-execution-acceptance.md#language-model-calls).
`call: http`, `call: openapi`, `call: mcp` and `call: a2a` run when the host names the allowed hosts in `options.http`; see
[HTTP calls](../../docs/s4-03-javascript-execution-acceptance.md#http-calls),
[OpenAPI calls](../../docs/s4-03-javascript-execution-acceptance.md#openapi-calls),
[MCP calls](../../docs/s4-03-javascript-execution-acceptance.md#mcp-calls) and
[A2A calls](../../docs/s4-03-javascript-execution-acceptance.md#a2a-calls).
`run: workflow` can start the workflows that the host passes in `options.workflows`; see
[child workflows](../../docs/s4-03-javascript-execution-acceptance.md#child-workflows).
`schema.resource` can use the documents that the host passes in `options.schemas`; nothing is fetched, see
[schema documents](../../docs/s4-03-javascript-execution-acceptance.md#schema-documents).
`emit` publishes events through the function in `options.events`; see
[emitted events](../../docs/s4-03-javascript-execution-acceptance.md#emitted-events).
`wait` pauses within the running process; see
[waiting](../../docs/s4-03-javascript-execution-acceptance.md#waiting).
`listen` takes the events that the host gives to the store of the run; see
[listening](../../docs/s4-03-javascript-execution-acceptance.md#listening).
With `options.storage` a run is kept in a SQLite file, and the same call continues it after a crash or restart
without repeating a call; see [stored runs](../../docs/s4-03-javascript-execution-acceptance.md#stored-runs).
`runSchedule` starts the runs of a workflow with a `schedule`; see
[schedules](../../docs/s4-03-javascript-execution-acceptance.md#schedules).
Fixed `continue`, scope-local named transitions, `exit`, and workflow `end`, also from a fork branch, are supported. Whole-definition admission precedes native graph construction.
Missing source generates the canonical one-task `agent:1.0.0@default` workflow,
which rejects unless the host passes a model.

A node of the host's own LangGraph graph may call this function. That graph then neither
stores nor streams the run's state, and aborting it stops the run and its current call.
The host's model and tools run in the context the host called from, so a graph that a tool
runs keeps its own saved state.

With `options.onObservation`, a workflow that requires `langgraph.streams@1.0.0`, and
optionally its `tasks`, `messages` and `custom` extensions, reports the
[native events](../../docs/s4-03-javascript-execution-acceptance.md#native-events) of its run
to that function. They match LangGraph Python on 92 shared runs.

The profile rejects expressions outside those slots, the variables `$event` and
`$resume_input`, schema keywords listed in the
[execution scope](../../docs/s4-03-javascript-execution-acceptance.md#data-schemas), every other call, every other kind of `run`, other task types,
and other native extensions. It has no public plan or public invocation. Values must be finite JSON, at most 1 MiB and depth 64, with integers in
JavaScript's safe range; `${` is evaluated as a jq expression only in those slots and
rejects elsewhere. jq has no time limit here, and a `timeout` cannot interrupt it, so an endless expression
blocks the event loop. An expression that uses up jq's memory ends its own run; other runs continue.
Compilation caps task names at 256 UTF-8 bytes, task references at 8 KiB,
total tasks at 256 and nested scope depth at eight; a shared
512-step budget bounds routing loops. `literalExecutionCapabilities()` exposes
these restrictions. `WorkflowExecutionError.asDict()` projects a bounded common
error code/message/reference without SDK objects or source excerpts. A declared
inline `raise.error` instead projects the literal standard error fields with
the canonical task `instance`, matching the Python contract. Runtime lookup
of errors is unsupported and rejects before execution; expression failures
project the common `expression_error` code.

Nine exact shared fixtures exercise this component and the Python adapters.
They cover literal data, sequences, local jumps, nested exit and workflow end;
they do not establish full cross-language parity. Neither checkpointing nor
common invocation identity is qualified by these cases.

Four additional shared fault fixtures cover inline errors, detail/title/type
message precedence, nested propagation and escaped canonical task references.
The current package suite passes 2637 tests; each actual Python SDK passes all
411 shared success/fault cases, 124 shared model-call cases, 55 shared fork cases, 64 shared HTTP cases, 224 shared OpenAPI cases, 288 shared MCP cases, 439 shared A2A cases and 103 shared child-workflow cases. This finite comparison does not establish full
schema or runtime parity. The pinned JS validator and core both check the `date-time`
and `json-pointer` formats; only the JS validator checks URI formats.
Fixtures use a valid JSON Pointer for a supplied error instance; broader format
parity remains part of S4-04.

The package is optional and is not included in production images, release
artifacts, or Python environments. Its future engine API must accept canonical
Open Workflow 1.0.3 inputs at its boundary; any typed internal plan must remain
private to this package and must not cross the public API or protocol boundary.
Python-only and JavaScript-only behavior still require separate evidence.

Run `npm ci` followed by `npm test` from this directory to check pinned schema
loading/validation and the native graph smoke test. The required Node 24 CI job
runs these checks and audits production dependencies; this validates the loader
foundation and the bounded literal component, not full JavaScript execution parity.

`Dockerfile.tests` builds an optional Node test image with dependencies and
compiled code installed at build time. It is not a production/release target.

See the [current integration record](../../docs/validation-history/main-integration-2026-10-25.md)
for hosted validation status. The finite actual-native outcome comparison does
not qualify the full engine or promote proposed/schema criteria.
