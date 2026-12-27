# Handoff — 2026-12-27

What is left, for whoever goes on. [TODO.md](TODO.md) stays the ordered backlog and [PROJECT.md](PROJECT.md) the
verified status; this page only gathers the open ends.

## Where the work stands

- PR #153 is merged (`0a0d892`). It needs nothing more.
- PR #155 brings the work after it into `main`: stored runs, waits, events, schedules, memory, owners and lifecycle events
  in the JavaScript engine, fixes in both Python engines, and the lifecycle events of the specification.
  The [changelog](CHANGELOG.md) lists it, with one breaking change: templates in call addresses.
- Checks do not start by themselves (`OWA_AUTOMATIC_CI` is not set). Start `ci.yml` and `postgres-ci.yml` by hand on a
  branch, and `external-sandbox-ci.yml`, `agent-framework-ci.yml`, `docs.yml` and `security.yml` before a merge.

## Decisions for the owner

| Decision | What depends on it |
| --- | --- |
| Dependabot #144, #145, #146, #147, #148, #151 and #154 | Dependency updates. None has run its checks. #147 changes the LangGraph packages and #151 twenty root packages, so test these two on their own. |
| The branch `docs/backlog-runtime-decision` | It adds acceptance tasks S5-01 to S5-04 from an external report to an old `TODO.md`. Adopt what still applies, or drop it; see the [open decisions](docs/open-decisions-2026-11-01.md#5-stage-5-backlog-branch). |
| A local embedding model for the JavaScript engine | The built-in knowledge tool. It needs a new package. |
| Which other calls the JavaScript engine gets: gRPC, AsyncAPI, MCP over stdio | S4-03, and the proposed tests for these calls. |
| Approvals and sandboxed processes in the JavaScript engine | S4-03; T27, T28, T40 and T41. |
| A way to suspend a run | The events `suspended` and `resumed`, and so T24. |
| What a branch that fails does in a fork with `compete: true` | T07. The specification does not say; all engines do what core does. |
| Agent Framework support, a transport for external events, multi-tenancy | S4-09, S4-10 and S4-11. Each needs a concrete user or requirement first. |

The branch `fix/strict-yaml-duplicate-keys` can be deleted: `main` refuses duplicate keys in workflows and in functions of
external catalogs with a stricter loader of its own.

## Open backlog

- **S4-02:** hosted qualification and the remaining stream modes of T50.
- **S4-03:** the JavaScript engine is a component, not a complete adapter. The decisions above block most of the rest.
- **S4-04:** 214 of the 443 proposed tests run on ADK, LangGraph Python and JavaScript. 229 are open: 50 whole-feature tests and 179
  about one schema field. 33 of the 774 schema constraints are unmapped. The
  [coverage bridge](resources/compatibility/README.md) has each one.

## Small differences that are known and not fixed

- Python accepts an unknown property at the top of a workflow, which the official schema allows; JavaScript refuses it.
- Core reads YAML 1.1, so `010`, `1_000` and `1e45` mean something else than in YAML 1.2, which JavaScript reads.
- `test_cancellation_terminates_descendant_process_tree` needs privileges that some containers do not give.
