# zod-to-surreal

A general-purpose TypeScript library for generating deterministic SurrealDB schema
definitions from Zod schemas. The intended API and acceptance criteria live in
[SPEC.md](./SPEC.md).

## Supported schemas

| Zod construct                              | Database mapping                                   |
| ------------------------------------------ | -------------------------------------------------- |
| `object`, `strictObject`                   | `SCHEMAFULL` tables and exact nested object types  |
| `string`, `boolean`, `number`              | String, bool, finite IEEE-754 float                |
| `int`, `number().int()`                    | Integer within JavaScript's safe range             |
| Numeric bounds and sign checks             | Inclusive/exclusive assertions                     |
| String `min`, `max`, `length`              | Unicode code-point counts, matching Zod 4.6        |
| `array(T)` and length bounds               | Typed arrays with element assertions               |
| `literal`, `enum`, `null`                  | Exact literal types                                |
| `union`, `discriminatedUnion`              | Branch-specific types, tags, and assertions        |
| `optional`, `nullable`, `nullish`          | Distinct `NONE` and `NULL` semantics               |
| Required top-level `record(string, T)`     | Typed wildcard fields and value assertions         |
| Regex, email, UUID                         | Compatible regex assertions; see limits below      |
| Bounded dates, fixed-precision UTC strings | Native `datetime`; use the SDK helpers below       |
| Top-level `.default(...)`                  | Static SQL snapshot of the default getter's result |

Other constructs fail with `SchemaGenerationError`: table, field path, construct,
and reason. Errors never expose partial SQL. Unsupported constructs include
custom conditions attached to built-in checks,
custom refinements, transforms, coercion, catchalls, recursive schemas, maps,
sets, functions, and symbols. Nested or optional/nullable dictionaries, constrained
dictionary keys, and dictionaries inside unions also fail explicitly.

```ts
import { z } from "zod";
import { defineTable, generateSurrealSchema } from "zod-to-surreal";

const User = defineTable({ name: "user", schema: z.object({ name: z.string() }) });
const result = generateSurrealSchema([User]);
// result.surql: DEFINE TABLE user SCHEMAFULL; ...
// result.manifest: normalized tables and fields, targeting SurrealDB 4
// result.diagnostics: warnings (empty for this schema)
```

Parse input with the table's Zod schema before sending it to the SDK. `z.object`
strips unknown input keys; `z.strictObject` rejects them. Generated definitions
describe parsed output. Names are escaped using the SDK's identifier encoder.
Tables and fields are sorted so registration order does not change the output.

Regex checks support ASCII literals/classes, `\d`, `\w`, groups, alternation,
anchors, and quantifiers. Only no flags or `u` are allowed; `u` also permits `.`
and negated classes. Lookarounds, backreferences, Unicode properties, `\s`, and
other flags fail. Email/UUID checks use Zod's own compatible patterns and remain
SDK strings, including versioned UUIDs. Wire strings must be valid Unicode;
unpaired JavaScript surrogates are rejected by the SDK helpers.
Empty classes and class-set operators fail. Numeric repetition bounds are capped
at 1000, with a conservative total expansion limit for nested repetitions.

Generation produces text only. Applications own database connections and
execution. The first release targets fresh databases, not automatic migrations.

## Record links

Use `recordLink("user")` for a `record<user>` field. Its Zod input and output are
SDK `RecordId` objects with a nonempty string or safe integer ID. Plain strings,
wrong tables, object IDs, and unsafe integers are rejected. The database owns the
record's own `id`, so leave it out of the table schema.

```ts
import { RecordId } from "surrealdb";
import { recordLink } from "zod-to-surreal";

const author = recordLink("user");
author.parse(new RecordId("user", "ada"));
```

Register every referenced table. Definitions are ordered by their dependencies;
missing and cyclic references fail before SQL is returned. Links validate identity
and table membership, not whether a target record currently exists.
The manifest records each link's target table and full source path, including
array wildcards. Missing-table diagnostics use that exact path.

## Indexes

```ts
const User = defineTable({
  name: "user",
  schema: z.object({ tenant: z.string(), email: z.email() }),
  indexes: [{ name: "tenant_email", fields: ["tenant", "email"], unique: true }],
});
```

Indexes may be ordinary or unique, with one or multiple fields. A string names a
literal top-level field; use an array such as `["profile", "display.name"]` for a
nested path. Composite field order is preserved. Unknown fields, duplicate names,
empty indexes, and unknown metadata options fail before SQL is returned.

## Defaults

`z.string().min(2).default("Ada")` generates a database `DEFAULT`. Each default
getter is read once per generation, including callback defaults. A callback's
result is frozen into that generation's SQL, not evaluated by the database.
Object, dictionary, nullable, and array defaults are supported at the top level.
It may produce different SQL on the next generation; use static values for
reproducible schemas. Zod still evaluates its own defaults when parsing input.

Defaults must be lossless JSON values and already satisfy the inner schema.
Nonfinite numbers and negative-zero defaults are rejected. Large numeric literals
use float syntax to retain the SDK's JavaScript number representation.
Only top-level defaults are supported. Apply optional/nullable wrappers before
`.default(...)`, and use defaults for record creation rather than patch updates.

## Dates and SDK values

Use `surrealDate()` for JavaScript dates bounded to UTC years 0000 through 9999,
or declare equivalent `z.date().min(...).max(...)` bounds. Unbounded dates are
rejected because the SDK cannot represent the entire JavaScript Date range.
Repeated date bounds normalize to their effective range; empty ranges fail.
ISO datetime strings require explicit precision from 0 through 9, UTC (`Z`),
and no extra string checks. Unspecified precision, offsets, and local times fail
because they cannot be mapped losslessly under this contract.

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
// parsed.at is Date; parsed.exact is a string with nine fractional digits.
```

The helpers parse with Zod, convert nested datetime values, omit undefined object
properties, preserve RecordId values, and reject unpaired surrogates. Reading a
record removes its database-owned `id` before validation. Database assertions
reject datetime precision that the declared Zod schema cannot represent.

The acceptance test combines multiple tables, nested objects, arrays, tagged
unions, constraints, defaults, dictionaries, dates, record links, and indexes.
It executes the SQL in the pinned engine and checks valid round-trips and
representative values rejected by both Zod and the database.

## Development

Use Node.js 24 (see `.node-version`) and npm. The tooling supports Node.js 22.12+,
24, and 26+. The library build targets ES2022, uses ES modules, and has no Node.js
globals or types in its compilation environment. Other runtimes are not tested yet.

```sh
npm ci
npm run check
```

| Command                 | Purpose                                                                  |
| ----------------------- | ------------------------------------------------------------------------ |
| `npm run build`         | Clean and compile JavaScript, declarations, and source maps into `dist/` |
| `npm run build:watch`   | Recompile library changes                                                |
| `npm run typecheck`     | Check source, tests, and Vitest configuration                            |
| `npm run lint`          | Check formatting, imports, and recommended Biome lint rules              |
| `npm run lint:fix`      | Apply safe Biome fixes and formatting                                    |
| `npm run format`        | Format files with Biome                                                  |
| `npm test`              | Run tests once                                                           |
| `npm run test:watch`    | Run tests in watch mode                                                  |
| `npm run test:coverage` | Generate terminal, HTML, and LCOV coverage reports                       |
| `npm run check`         | Run lint, type checking, coverage, and the library build                 |
| `npm pack --dry-run`    | Run all checks and inspect the package contents                          |

CI runs the same checks on Node.js 22, 24, and 26. No database server, Docker,
credentials, or network connection is needed to run the embedded test.

## Dependencies and compatibility

| Component                | Configuration                                           |
| ------------------------ | ------------------------------------------------------- |
| Zod                      | Peer dependency `^4.6.7`, development version 4.6.7     |
| SurrealDB JavaScript SDK | Peer dependency `^2.2.2`, development version 2.2.2     |
| SurrealDB database       | Target major version 4, embedded engine pinned to 4.0.1 |
| Embedded adapter         | `@surrealdb/node` 3.2.0, development only               |

The peers are also installed as development dependencies for compilation and
tests. The embedded adapter and native database engine are not runtime
dependencies of the published library. See the SDK's
[embedded-engine documentation](https://surrealdb.com/docs/reference/javascript/concepts/embedded-engines).

The smoke test checks the actual database version, stores parsed Zod output,
reads back an SDK `RecordId`, and verifies that both Zod and the database reject
an empty name. It validates the test infrastructure, not generator conformance.

## Package

The package has an ESM entry point, TypeScript declarations, source maps, and an
explicit files allowlist. `npm pack` runs all checks before creating an archive.
There is no CommonJS build. Publication and licensing remain to be decided;
the package is currently marked `UNLICENSED`.
