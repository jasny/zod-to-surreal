# zod-to-surreal

A general-purpose TypeScript library for generating deterministic SurrealDB schema
definitions from Zod schemas. The intended API and acceptance criteria live in
[SPEC.md](./SPEC.md).

## Status

The generator currently supports multiple `z.object` / `z.strictObject` tables
with plain strings, booleans, and finite numbers (`string`, `bool`, `float`).
Numbers use IEEE-754 doubles, with assertions rejecting infinities and NaN.
`z.int()` and `z.number().int()` generate `int` fields bounded to JavaScript's
safe integer range, from -9007199254740991 to 9007199254740991.
Numeric `min`, `max`, `gt`, `gte`, `lt`, `lte`, `positive`, `negative`, and
`nonnegative` checks generate equivalent inclusive or exclusive assertions.
String `min`, `max`, and `length` count Unicode code points, matching Zod 4.6 even for
emoji and combining marks. Wire strings must contain valid Unicode scalar values;
unpaired JavaScript surrogates cannot be represented faithfully by the SDK.
`.optional()` permits absence (`NONE`), `.nullable()` permits `NULL`, and
`.nullish()` permits both. Assertions run only for present, non-null values.
An `undefined` object property is omitted when stored; it is not stored as null.
`z.literal`, string enums, and `z.null()` produce exact literal/union types.
Literal values are safely quoted; nonfinite numbers, bigint, undefined, and
unpaired surrogates are rejected.
Arrays produce `array<T>` types, including nested arrays. Element assertions and
array `min`, `max`, and `length` checks are enforced by the database. Array error
paths use `*` for an element, for example `tags.*`.
Nested objects use exact object literal types, including objects inside arrays.
The database rejects undeclared nested properties and enforces each nested rule.
Optional parents and nullable parents guard their children's assertions.
Recursive objects and catchalls fail with a field path.
Unions and discriminated unions preserve literal tags and branch-specific rules.
For example, `z.union([z.string().min(2), z.int().min(10)])` permits `"ab"` and
`10`, but rejects `"a"` and `9`. Branch order does not affect generated SQL.
Required top-level `z.record(z.string(), T)` fields use typed wildcard definitions and
assertions for every dictionary value. They never use `FLEXIBLE`. Nested
dictionaries, optional/nullable dictionaries, constrained keys, and dictionaries inside union branches fail
explicitly.

Regex checks support ASCII literals, positive character classes, `\d`, `\w`,
groups, alternation, anchors, and ordinary quantifiers. Flags must be empty or
`u`; `u` additionally permits `.` and negated classes with Unicode code-point
semantics. Lookarounds, backreferences, Unicode properties, `\s`, and other
flags fail explicitly. Anchors remain strict at the end of a string.
Email and UUID checks use Zod's own compatible patterns, including versioned
UUIDs. They remain strings in the SDK, not native SurrealDB UUID objects.
Other types and checks fail explicitly with a
`SchemaGenerationError` containing the table, field path, construct, and reason.
Errors never expose partial SQL. Record IDs belong to SurrealDB and must not
appear in a table's Zod shape. Catchalls and custom object checks are rejected.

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

Generation will produce text only. Applications own database connections and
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
It may produce different SQL on the next generation; use static values for
reproducible schemas. Zod still evaluates its own defaults when parsing input.

Defaults must be lossless JSON values and already satisfy the inner schema.
Only top-level defaults are supported. Apply optional/nullable wrappers before
`.default(...)`, and use defaults for record creation rather than patch updates.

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
