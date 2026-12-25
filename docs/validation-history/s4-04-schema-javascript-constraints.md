# S4-04 schema constraints on the JavaScript validator

Recorded 2026-12-25. This is a local development run, not hosted CI and not a
conformance result.

<a id="schema-javascript-run"></a>

## Schema JavaScript run

Commands (Linux, Node 24.24.0), from the repository root and from `engines/langgraph-js`:

```
uv run --locked pytest tests/contract/test_schema_constraint_cases.py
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

## Not claimed

- The checks run on the subschema that contains the keyword, in both languages. They do not
  show that a whole workflow is admitted or rejected at runtime.
- The 33 unmapped rows are not covered. `format` is one of them, and there the two
  validators are known to differ.
- Error messages are not compared.
- No row is verified, and the per-row reasons in the coverage bridge still describe the
  Python selector that each row links to.
