# zod-to-surreal

Generate SurrealDB 4 schema definitions and conservative migration SQL from Zod 4
schemas. The library returns text and a manifest; it never executes queries.

## Installation

```sh
npm install zod-to-surreal zod surrealdb
```

## Usage

```ts
import { z } from "zod";
import { defineTable, generateSurrealSchema } from "zod-to-surreal";

const User = defineTable({
  name: "user",
  schema: z.object({ name: z.string().min(1), email: z.email().optional() }),
  indexes: [{ name: "email_unique", fields: ["email"], unique: true }],
});
const result = generateSurrealSchema([User]);
// result.surql contains the complete initial schema as SurrealQL.
// result.manifest describes the schema; diagnostics include warnings.

// db is already connected, with the intended namespace and database selected.
await db.query(result.surql);
```

`generateSurrealSchema` only generates SQL. The caller inspects, saves, versions,
and executes it with the SurrealDB SDK. For an existing schema, use
[migration mode](#migrations) to generate only the supported changes.

Parse input with Zod before sending it to the SDK. `z.object` strips unknown keys;
`z.strictObject` rejects them. Generated rules describe parsed output. SurrealDB
rejects undeclared fields. Tables, fields, indexes, and union branches have stable
ordering. Identifiers and literals are safely escaped.

Unsupported schemas throw `SchemaGenerationError` with a `diagnostics` array.
Each entry contains `severity`, `table`, `path`, `construct`, and `reason`.
Errors never expose partial SQL. Array paths use `*`, for example `tags.*`.

## Support

| Zod construct                              | Mapping                                           |
| ------------------------------------------ | ------------------------------------------------- |
| `object`, `strictObject`                   | `SCHEMAFULL` tables and exact nested object types |
| `string`, `boolean`, `number`              | String, bool, finite IEEE-754 float               |
| `int`, `number().int()`                    | Integer within JavaScript's safe integer range    |
| Numeric bounds and sign checks             | Inclusive/exclusive assertions                    |
| String `min`, `max`, `length`              | Unicode code-point counts, matching Zod 4.6       |
| `array(T)` and length bounds               | Typed arrays and element assertions               |
| `literal`, `enum`, `null`                  | Exact values, including numeric enums             |
| `union`, `discriminatedUnion`              | Branch-specific types, tags, and assertions       |
| `optional`, `nullable`, `nullish`          | Distinct absence (`NONE`) and `NULL`              |
| Required top-level `record(string, T)`     | Typed wildcard fields and value assertions        |
| Regex, email, UUID                         | Compatible patterns; UUIDs remain SDK strings     |
| Bounded dates, fixed-precision UTC strings | Native `datetime` via the SDK helpers             |
| Top-level `.default(...)`                  | Static SQL snapshot of the getter's result        |

Custom refinements, custom conditions on checks, transforms, coercion, catchalls,
recursive schemas, maps, sets, functions, symbols, and other unlisted constructs
fail explicitly. Dictionaries cannot be nested, optional/nullable, constrained by
key rules, or placed inside union branches. No mapping uses `any` or `FLEXIBLE`.

Regex supports ASCII literals/classes, `\d`, `\w`, groups, alternation, anchors,
and quantifiers. Only no flags or `u` are allowed; `u` also permits `.` and negated
classes. Lookarounds, backreferences, Unicode properties, `\s`, empty classes,
and class-set operators fail. Numeric repetition bounds are limited to 1000,
with a conservative total expansion limit. Email and UUID use Zod's compatible
patterns, including versioned UUIDs.

## Links and indexes

```ts
import { RecordId } from "surrealdb";
import { recordLink } from "zod-to-surreal";

const Team = defineTable({ name: "team", schema: z.object({ name: z.string() }) });
const Member = defineTable({
  name: "member",
  schema: z.object({ name: z.string(), team: recordLink("team") }),
  indexes: [{ name: "team_name", fields: ["team", "name"], unique: true }],
});
generateSurrealSchema([Member, Team]);
const input = Member.schema.parse({ name: "Ada", team: new RecordId("team", "engineering") });
```

Links require SDK `RecordId` values with nonempty string or safe integer IDs.
Plain strings, wrong tables, object IDs, and unsafe integers fail. SurrealDB owns
a record's own `id`; omit it from the table schema. Links validate identity and
table membership, not whether the target record exists.

Register every referenced table. Dependencies determine output order; missing or
cyclic references fail. The manifest retains each link's target and full source
path, also used in missing-table errors.

Indexes may be ordinary or unique, with one or multiple fields. Strings name
literal top-level fields; `["profile", "display.name"]` names a nested path.
Composite field order is preserved. Unknown fields, duplicate names or fields,
empty indexes, and unknown metadata options fail.

## Defaults

`z.string().min(2).default("Ada")` generates a database `DEFAULT`. Each getter is
read once per generation, including callback defaults. Its result becomes static
SQL, not a database-side function. Callbacks may change SQL between generations;
use static values for reproducible schemas. Zod evaluates its own defaults when
parsing application input.

Defaults must already satisfy the inner schema and be lossless JSON values.
Objects, dictionaries, arrays, and null are supported. Nonfinite numbers and
negative-zero defaults fail. Large numeric values use float syntax to preserve
the SDK's JavaScript number representation. Defaults must be top-level; apply
optional/nullable wrappers before `.default(...)`. They target record creation,
not patch updates.

## Dates and SDK conversion

`surrealDate()` bounds JavaScript dates to UTC years 0000 through 9999. Equivalent
`z.date().min(...).max(...)` bounds also work; repeated bounds normalize to the
effective range. Empty ranges and unbounded dates fail because the SDK cannot
represent the entire JavaScript Date range.

ISO datetime strings require UTC (`Z`), explicit precision from 0 through 9, and
no extra string checks. Unspecified precision, offsets, and local times fail.
Database assertions reject precision the declared schema cannot represent.

```ts
import { fromSurrealRecord, surrealDate, toSurrealRecord } from "zod-to-surreal";

const Event = defineTable({
  name: "event",
  schema: z.object({ at: surrealDate(), exact: z.iso.datetime({ precision: 9 }) }),
});
const wire = toSurrealRecord(Event, {
  at: new Date("2024-01-01T00:00:00Z"),
  exact: "2024-01-01T00:00:00.123456789Z",
});
// Send wire to the SDK. Both fields are SDK DateTime values.
const parsed = fromSurrealRecord(Event, wire);
// parsed.at is Date; parsed.exact retains nine fractional digits.
```

Helpers parse with Zod, convert nested datetimes, preserve RecordId values, omit
undefined object properties, and reject unpaired Unicode surrogates. Undefined
array elements remain `NONE`. Reading removes the database-owned `id` before
validation. Use these helpers for schemas containing dates.

## Migrations

Pass a fresh schema snapshot to generate changes for a new or existing database.
Using the `User` table above:

```ts
import { SCHEMA_INFO_QUERY } from "zod-to-surreal";

const [current] = await db.query(SCHEMA_INFO_QUERY);
const result = generateSurrealSchema([User], { current });

if (result.surql) {
  await db.query(`BEGIN TRANSACTION;\n${result.surql}\nCOMMIT TRANSACTION;`);
}
```

`SCHEMA_INFO_QUERY` reads schema metadata into `current.database` and
`current.tables`, including fields, assertions, defaults, and indexes. Pass the
single result object as `current`, not the SDK's outer results array.

Inspection also succeeds on a new database without tables, so no schema-existence
check or catch is needed. Connection, authentication, permissions, and
namespace/database selection remain caller concerns. When nothing changed,
`result.surql` is `""` and the application skips execution.

### Limitations

Migration mode assumes the initial tables, fields, and indexes were generated by
`zod-to-surreal` and have not been manually modified. It is not a migration tool
for arbitrary existing schemas. Supported metadata is validated, but a snapshot
cannot prove where a schema originally came from.

Snapshots use SurrealDB 4's internal `INFO ... STRUCTURE` format, tested on 4.0.1;
it may change between versions. Invalid, incomplete, or incompatible snapshots
fail explicitly and are never treated as an empty database.

- New tables, optional fields, and ordinary/unique indexes are supported.
- Proven field widenings are supported: optional/nullable/nullish wrappers, enum
  expansion, additional scalar union alternatives, and enum expansion in arrays.
  Existing alternatives and their numeric storage representation must be preserved.
- Numeric/date bounds and string/array length bounds may be relaxed, and constraints
  may be removed when the old assertions prove the new ones. Checks are based on
  the old definition, without reading records. Defaults must stay unchanged.
- New required fields on existing tables require a manual backfill, even if the
  table happens to be empty or the field has a default. Inspection reads metadata,
  not records. `DEFAULT` applies to new records, not existing ones.
- Missing tables, fields, and indexes are preserved, with diagnostic warnings.
  Renames and removals are manual; there is no automatic pruning or data deletion.
- Existing indexes cannot change their columns, column order, or uniqueness.
  A new unique index can fail if stored values contain duplicates. The example's
  transaction rolls back the schema additions when that happens.
- Schemaless tables, custom permissions, events, computed fields, and other
  manually managed definitions are outside the supported migration contract.

For example, `z.string().min(1)` can become `.min(1).optional()`,
`z.enum(["a", "b"])` can become `z.enum(["a", "b", "c"])`, and `z.int()` can
become `z.union([z.int(), z.string()])`. Accepted changes emit `DEFINE FIELD
OVERWRITE`, preserve existing values and indexes, and need no row transformation.

Narrowing, changed defaults, object-shape changes, replacement regex patterns,
and changes that cannot be proved safe require a manual migration. `int` to
`float` is also manual, including union changes that would convert existing
integers to floats. Some logical widenings, such as enum-to-string replacement,
are not accepted without a row migration by the pinned engine and remain manual.
This is a conservative checker for generated definitions, not a general theorem
prover for arbitrary SurrealQL assertions.

Comparisons normalize engine formatting without discarding expression precedence
or literal values. An unchanged schema produces no statements, including when
SurrealDB has added inferred array wildcard fields. If any requested change is
unsupported, generation throws `SchemaGenerationError` without partial SQL.

Read a fresh snapshot before generating and serialize schema deployments. The
library has no migration history, concurrency locks, stale-snapshot detection,
automatic data transformations, or rollback orchestration. The returned manifest
describes the requested definitions; preserved definitions remain in the database.

## Compatibility and packaging

Peer dependencies are `zod ^4.6.7` and `surrealdb ^2.2.2`, tested with 4.6.7 and
2.2.2. The database target is SurrealDB 4, verified against the pinned 4.0.1
embedded engine with adapter `@surrealdb/node` 3.2.0. The adapter and native engine
are development dependencies only. See the SDK's
[embedded-engine documentation](https://surrealdb.com/docs/reference/javascript/concepts/embedded-engines).

The package provides ESM, TypeScript declarations, and source maps. There is no
CommonJS build. The library targets ES2022 without Node.js globals or types;
other runtimes are not tested yet. See [SPEC.md](./SPEC.md) for the full contract.

## Contributing

See [CONTRIBUTING.md](https://github.com/jasny/zod-to-surreal/blob/main/CONTRIBUTING.md) for development checks and the release process.

## License

[MIT](./LICENSE).
