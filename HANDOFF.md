# Handoff — 2027-01-01

What is left, for whoever goes on. [TODO.md](TODO.md) stays the ordered backlog and [PROJECT.md](PROJECT.md) the
verified status; this page only gathers the open ends.

## Where the work stands

- The dependency updates of January were merged with PR #163, and the `tools` stream profile of S4-02 is in a pull request after it. The
  [maintenance list in TODO.md](TODO.md) has what was updated and what was left on purpose, and the [changelog](CHANGELOG.md) the
  changes.
- The Dependabot updates of December are done (PRs #157, #158, #160 and #161).
- Checks do not start by themselves (`OWA_AUTOMATIC_CI` is not set). Open the pull request first, wait until its skipped runs
  appear, and then start `ci.yml`, `postgres-ci.yml`, `external-sandbox-ci.yml`, `agent-framework-ci.yml`, `docs.yml` and
  `security.yml` by hand on the branch. Runs started earlier can be cancelled when the pull request opens.

## For the next session

1. Ask the owner about the decisions below. They block most of S4-03 and part of S4-04.
2. Without a decision, continue with S4-02: its hosted qualification and what is left of T50. Every stream mode of LangGraph Python now
   has a profile; see the [stream acceptance](docs/s4-02-native-streams-acceptance.md).
3. The MCP (2.4.1), A2A (1.4.1) and gRPC (1.86.1) packages accept only their reviewed versions, so an update is a review of its own
   and not a normal dependency update.
4. `core/pyproject.toml` pins the same versions as the root package, and a test checks it. Dependabot does not watch that folder, so
   an update of the root package has to change it too.
5. After an update of a base image, look for paths in its Dockerfile that name the old version.

## Decisions for the owner

| Decision | What depends on it |
| --- | --- |
| The branch `docs/backlog-runtime-decision` | It adds acceptance tasks S5-01 to S5-04 from an external report to an old `TODO.md`. Adopt what still applies, or drop it; see the [open decisions](docs/open-decisions-2026-11-01.md#5-stage-5-backlog-branch). |
| A local embedding model for the JavaScript engine | The built-in knowledge tool. It needs a new package. |
| Which other calls the JavaScript engine gets: gRPC, AsyncAPI, MCP over stdio | S4-03, and the proposed tests for these calls. |
| Approvals and sandboxed processes in the JavaScript engine | S4-03; T27, T28, T40 and T41. |
| A way to suspend a run | The events `suspended` and `resumed`, and so T24. |
| What `read: data` gives for a binary event (`data_base64`) | T23. Today it is null on all engines, and only `envelope` and `raw` have the content. |
| Whether an interrupted call is repeated with its idempotency key | T26 and T57. Today the run fails as unresolved on all engines. So does one that stops while a child workflow runs, on the Python engines. |
| Credentials and request bodies for OpenAPI calls in the JavaScript engine | T37. |
| What a branch that fails does in a fork with `compete: true` | T07. The specification does not say; all engines do what core does. |
| Agent Framework support, a transport for external events, multi-tenancy | S4-09, S4-10 and S4-11. Each needs a concrete user or requirement first. |

These branches are merged or replaced, and the owner can delete them: `fix/strict-yaml-duplicate-keys` (`main` refuses duplicate
keys in workflows and in functions of external catalogs with a stricter loader of its own), the three `dependabot/` branches
of PRs #151, #159 and #160, and the `codex/` branches.

## Open backlog

- **S4-02:** hosted qualification of the `tools` stream profile and the rest of T50.
- **S4-03:** the JavaScript engine is a component, not a complete adapter. The decisions above block most of the rest.
- **S4-04:** 216 of the 443 proposed tests run on ADK, LangGraph Python and JavaScript. 227 are open: 48 whole-feature tests and 179
  about one schema field. T23 has cases, and only a decision on binary events is open. 33 of the 774 schema constraints are unmapped. The
  [coverage bridge](resources/compatibility/README.md) has each one.

## Small differences that are known and not fixed

- Python accepts an unknown property at the top of a workflow, which the official schema allows; JavaScript refuses it.
- Core reads YAML 1.1, so `010`, `1_000` and `1e45` mean something else than in YAML 1.2, which JavaScript reads.
- `test_cancellation_terminates_descendant_process_tree` needs privileges that some containers do not give.
