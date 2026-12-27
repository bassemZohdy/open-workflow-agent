# S4-04 schema constraints in JavaScript and in whole workflows

Recorded 2026-12-25. This is a local development run, not hosted CI and not a
conformance result.

<a id="schema-javascript-run"></a>

## Schema JavaScript run

Commands (Linux, Node 24.24.0), from the repository root and from `engines/langgraph-js`:

```
uv run --locked pytest tests/contract/test_schema_constraint_cases.py tests/contract/test_schema_constraint_workflows.py
npm test
```

The Python [required](s4-04-schema-required-constraints.md),
[value](s4-04-schema-value-constraints.md) and
[masked](s4-04-schema-masked-constraints.md) runs choose, for each of 741 extracted rows,
instances that show the effect of exactly that keyword. Those 1,852 checks are now written
to [a shared fixture](../../tests/fixtures/schema-constraint-cases.json). The Python test
fails when the fixture no longer equals the probes that Python runs.

`engines/langgraph-js/test/schema-constraints.test.ts` runs every check with
`@cfworker/json-schema`, in the dialect that the JavaScript engine uses for definitions, on
the pinned official schema. All 1,852 verdicts equal Python's. With an older dialect
selected, the test fails, so it does depend on the validator.

<a id="schema-workflow-run"></a>

## Whole workflows

The checks above use only the subschema that contains the keyword. A second
[shared fixture](../../tests/fixtures/schema-constraint-workflows.json) shows 730 of the 741
rows in whole workflows, through each engine's own loader. It has 44 valid workflows.

| Effect | Rows | What both languages show |
| --- | ---: | --- |
| `rejects` | 675 | One changed value makes admission fail. Without the constraint, the workflow is valid. |
| `allows` | 23 | The workflow is valid. Without the constraint, it is not. |
| `accepts` | 32 | A default, or an object open to unknown properties, is accepted. Nothing is rejected. |

For 91 rows another constraint rejects the same value, for example the outer "no unknown
properties" rule of a task. The fixture names these constraints, and they are removed too.

Eleven rows cannot be shown in a workflow. Nothing refers to the definitions
`processResult` (`SC0732` to `SC0737`) and `asyncApiInboundMessage` (`SC0747` to `SC0749`).
`SC0455` always has a sibling that rejects the same values, and `SC0614` stands beside an
empty schema that accepts everything.

## Difference found: expressions beside a format

`error.instance` and the `time` of an emitted event may be a formatted string or a runtime
expression, and exactly one of the two must match. The JavaScript validator checks `format`;
Python's did not until 2026-12-26.

| Value | Python core before | JavaScript, and core now |
| --- | --- | --- |
| Valid format, such as `/a` or `2026-01-01T00:00:00Z` | accepted | accepted |
| Expression, such as `${ .x }` | rejected: both alternatives match | accepted |
| Other text, such as `yesterday` | accepted | rejected |

Core now checks these two formats by the rules of the JavaScript validator: both give the same
verdict on 100000 generated values. So such expressions work, and malformed values that were
accepted before are refused. [Shared cases](../../tests/fixtures/javascript-emit.json) cover the `time` of an event.
The value that an
expression gives is not checked, on any engine.

URI fields differed too until 2026-12-26: the JavaScript validator refused characters that a URI cannot have, as
in `https://example.test/^`, and also valid templates such as `{pet.id}`. Core checks only the pattern in the schema. The JavaScript
engine now leaves out the format `uri-template` when it checks a workflow, so it does the same. The packaged
schema file and its checksum are unchanged, and the comparison above still uses it as it is.
Both gave the same verdict on 2747 generated addresses, types and sources, except for text that ends with a line
break. Python's patterns allow one there and JavaScript's do not.

## Not claimed

- The 33 unmapped rows are not covered. `format` is one of them.
- Only schema validation is shown. A valid workflow can still use a feature that the runtime
  does not enable.
- Error messages are not compared.
- No row is verified, and the per-row reasons in the coverage bridge still describe the
  Python selector that each row links to.
