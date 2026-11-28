# zod-to-surreal

Generate SurrealDB 4 schema definitions from Zod 4 schemas. Generation returns
text and a manifest; it never connects to a database or applies migrations.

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
// result.surql: DEFINE TABLE user SCHEMAFULL; ...
// result.manifest: normalized tables, fields, constraints, links, and indexes
// result.diagnostics: structured diagnostics
```

`generateSurrealSchema()` only generates SQL; it does not create anything in the
database. Execute the SQL explicitly with an SDK client that is already connected
and has selected the intended namespace and database:

```ts
const { surql } = generateSurrealSchema([User]);
await db.query(surql);
```

This separation lets you inspect, save, or version the SQL before applying it.
The generated definitions target a fresh database, not migrations of existing data.

Parse input with Zod before sending it to the SDK. `z.object` strips unknown keys;
`z.strictObject` rejects them. Generated rules describe parsed output. SurrealDB
rejects undeclared fields. Tables, fields, indexes, and union branches have stable
ordering. Identifiers and literals are safely escaped.

Unsupported schemas throw `SchemaGenerationError` with a `diagnostics` array.
Each entry contains `severity`, `table`, `path`, `construct`, and `reason`.
Errors never expose partial SQL. Array paths use `*`, for example `tags.*`.

## Inspect an existing schema

```ts
import { SCHEMA_INFO_QUERY } from "zod-to-surreal";

const [current] = await db.query(SCHEMA_INFO_QUERY);
```

Run this on a connected SDK client with the intended namespace and database
selected. One query returns `current.database` with database metadata and
`current.tables` with each table's name and `definition`, including fields,
assertions, defaults, and indexes. It reads schema metadata only.
Type and expression strings use the database's canonical formatting, which can
differ from generated SQL in quoting, whitespace, parentheses, and float notation.

The query uses SurrealDB 4's `INFO ... STRUCTURE` format, tested on 4.0.1. That
format is internal and may change between versions. The snapshot is intended for
future migration planning; the generator currently supports fresh schemas.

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

## Development

Use Node.js 24 and npm. Tooling supports Node.js 22.12+, 24, and 26+. The ESM
library targets ES2022 without Node.js globals or types; other runtimes are not
tested yet.

```sh
npm ci
npm run check
```

| Command                           | Purpose                                              |
| --------------------------------- | ---------------------------------------------------- |
| `npm run check`                   | Biome, type checking, coverage, and a clean build    |
| `npm run build`                   | JavaScript, declarations, and source maps in `dist/` |
| `npm run lint:fix`                | Safe Biome fixes and formatting                      |
| `npm run typecheck`               | Check source, tests, and configuration               |
| `npm test` / `npm run test:watch` | Run once / watch                                     |
| `npm run test:coverage`           | Terminal, HTML, and LCOV reports                     |
| `npm pack --dry-run`              | Run checks and inspect package contents              |

CI checks Node.js 22, 24, and 26. Tests use embedded SurrealDB, without Docker,
credentials, a database server, or a network connection. The acceptance fixture
combines the supported features, checks deterministic SQL, round-trips valid
parsed data, and verifies representative values rejected by both systems.

## Compatibility and packaging

Peer dependencies are `zod ^4.6.7` and `surrealdb ^2.2.2`, tested with 4.6.7 and
2.2.2. The database target is SurrealDB 4, verified against the pinned 4.0.1
embedded engine with adapter `@surrealdb/node` 3.2.0. The adapter and native engine
are development dependencies only. See the SDK's
[embedded-engine documentation](https://surrealdb.com/docs/reference/javascript/concepts/embedded-engines).

The package provides ESM, TypeScript declarations, and source maps. `npm pack`
runs all checks. There is no CommonJS build or automatic migration support.
Publication and licensing remain undecided; the package is `UNLICENSED`.
See [SPEC.md](./SPEC.md) for the full contract.
