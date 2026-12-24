# S4-04 masked schema-constraint execution

Recorded 2026-12-24. This is a local development run, not hosted CI and not a
conformance result.

<a id="schema-masked-run"></a>

## Schema masked run

Command (root environment, Linux):

```
uv run --locked pytest tests/contract/test_schema_masked_constraints.py tests/contract/test_schema_value_constraints.py tests/contract/test_schema_required_constraints.py tests/ci/test_consolidation_tracking.py
```

The [required](s4-04-schema-required-constraints.md) and
[value](s4-04-schema-value-constraints.md) runs credit a row only when its keyword
alone causes a rejection. They could not credit rows where a sibling keyword rejects the
same probe, such as `type` beside `const`, or where no valid instance could be generated.

This run starts from a hand-written instance that the real enclosing subschema accepts.
Each probe is rejected by the real subschema. It is still rejected with the smallest set
of masking siblings removed, and accepted once the row's own keyword is removed too. The
bridge records the removed siblings for every row, and the test checks that record.

| Keyword | Newly credited |
| --- | ---: |
| `type` | 50 |
| `allOf` | 12 |
| `unevaluatedProperties` | 8 |
| `required` | 6 |
| `additionalProperties`, `maxProperties` | 3 each |
| `if`, `then`, `else`, `minItems`, `not` | 1 each |

Of these 87 rows, 22 needed no sibling removed. The other 65 needed exactly one:
`allOf` (18), `oneOf` (14), `enum` (14), `unevaluatedProperties` (12), `const` (6) or
`$ref` (1).

## Correction to earlier credits

The inventory was extracted from the upstream `v1.0.3` tag. The packaged schema is a
[later reviewed upstream snapshot](../../resources/open-workflow/1.0.3/SCHEMA_SOURCE.md),
so some rows describe a value that the snapshot does not contain. The earlier selectors
did not compare the two. All three now require the packaged value to equal the row's
value. `SC0095`, `SC0580`, `SC0583` and `SC0586` fail that check and return to `unmapped`.
The total is therefore 658 − 4 + 87 = **741 executed** and **33 unmapped**.

## Unmapped rows

- The snapshot declares a different value (14): `SC0001`, `SC0095`, `SC0146`, `SC0172`,
  `SC0209`, `SC0279`, `SC0285`, `SC0291`, `SC0297`, `SC0423`, `SC0580`, `SC0583`,
  `SC0585`, `SC0586`.
- The snapshot does not contain the extracted pointer (2): `SC0246`, `SC0579`.
- The row names a property, not a keyword (8): `SC0069`, `SC0077`, `SC0418`, `SC0539`,
  `SC0556`, `SC0574`, `SC0602`, `SC0701`.
- The keyword rejects nothing where it stands (2): `SC0163`, `SC0613`.
- The evidence rule is undecided (7): `$schema` `SC0002`; `format` `SC0493`, `SC0496`,
  `SC0499`, `SC0563`, `SC0582`, `SC0606`.

## Not claimed

- No row is `verified`; `executed` only means the named selector ran.
- A masked row is redundant for its probe in the real schema: a sibling also rejects it.
  The evidence shows that the keyword is operative, not that it alone protects a workflow.
- An `allOf` row shows that the combinator is operative, not that every branch is enforced.
- Python's validator on the packaged schema only: not runtime admission, not the
  JavaScript validator and not any proposed multi-runtime test.
