# zod-to-surreal: initial specification

## Purpose

Build a general-purpose TypeScript library that generates SurrealDB schema definitions from Zod schemas. Application authors define the shape and validation of stored data once in Zod. The library compiles the supported parts into deterministic SurrealQL and reports anything it cannot translate. This first release must be useful without LetsBuildIt-specific concepts.

The direction is **Zod -> SurrealDB**. The Zod definitions remain the source of truth. The library must not infer a model from an existing database or generate application-specific event processors.

## Target and scope

- Target Zod 4 and a pinned, documented SurrealDB major version. Implement and test against the same version. Do not silently emit version-dependent syntax for another version.
- Generate `DEFINE TABLE ... SCHEMAFULL`, `DEFINE FIELD`, and `DEFINE INDEX` statements for multiple tables.
- Provide a small TypeScript API for registering a table's Zod schema and database-only metadata, then generating a SurrealQL string and structured diagnostics.
- Keep field shape, nullability, literals, and supported constraints in Zod. Put database-only concerns, such as table names and indexes, in explicit metadata adjacent to the Zod schema.
- Generate text only. The application decides where its database lives and when to execute the statements.

## Public API

The exact names may change during implementation, but the API must express this model without inspecting application code or querying a database:

```ts
import { z } from "zod";
import { defineTable, generateSurrealSchema } from "zod-to-surreal";

const User = defineTable({
  name: "user",
  schema: z.object({
    name: z.string().min(1).max(100),
    email: z.email().optional(),
    age: z.number().int().min(0).nullable(),
    tags: z.array(z.string()),
    profile: z.object({ displayName: z.string() }).optional(),
  }),
  indexes: [
    { name: "user_email_unique", fields: ["email"], unique: true },
  ],
});

const result = generateSurrealSchema([User]);
// result.surql: deterministic DEFINE statements
// result.manifest: normalized table, field, and index definitions
// result.diagnostics: errors or warnings with table and Zod field path
```

The generator must never emit partial success when it encounters an unsupported construct. A compile error must identify the table, field path, construct, and reason. The API must expose a typed error or error result suitable for CI. No `any` fallback or `SCHEMALESS` fallback is allowed.

## Initial feature set

| Zod construct | Required SurrealDB result |
| --- | --- |
| `z.object`, `z.strictObject` | `SCHEMAFULL` table or nested typed object; named properties only |
| Nested objects and arrays of objects | Nested field definitions or an equivalent exact object type |
| `z.string`, `z.boolean`, `z.number`, `z.number().int()` | Appropriate SurrealDB scalar type; integer remains integer |
| `z.date`, `z.iso.datetime()` | SurrealDB `datetime`, with an explicit SDK/wire conversion contract |
| String `min`, `max`, `length` | `ASSERT` enforcing the same bound |
| String `regex` | Equivalent assertion for a documented, tested common regex subset; reject unsupported patterns |
| Number `min`, `max`, positive, nonnegative | `ASSERT` enforcing the same bound |
| `z.email`, `z.uuid` | Equivalent built-in check or assertion, with conformance tests |
| `z.array(T)` and array length bounds | Typed array and equivalent length constraints |
| `z.record(z.string(), T)` for supported `T` | Typed dictionary keys and values; reject if the target cannot enforce the declared value shape |
| `z.literal`, `z.enum`, unions of supported types/objects | SurrealDB literal or union types; preserve discriminator fields |
| `z.discriminatedUnion` | Equivalent tagged object union, including literal discriminator values |
| `.optional()`, `.nullable()`, `.nullish()` | Preserve the distinction between absent (`NONE`) and `NULL` |
| Serializable `.default(valueOrFunction)` | Equivalent database `DEFAULT`, when semantics match |
| Multiple tables | Stable output order and references to declared tables |
| Ordinary and unique indexes | Explicit `DEFINE INDEX` statements, including composite indexes |

The implementation must define and test how `z.object` parsing strips unknown input keys while a `SCHEMAFULL` table rejects them. The parity contract applies to the **parsed Zod output** sent to SurrealDB, not arbitrary raw input. The generator must document any case where the database accepts a wider set of values than Zod, and must not label such a mapping exact.

Record IDs and `record<table>` links are common SurrealDB features and belong in the initial release. Provide an explicit helper or metadata contract for them. Specify both the Zod-side runtime/wire representation and the SurrealDB representation, including how the SDK's `RecordId` is handled. Do not treat a plain string as a record link without an explicit conversion and validation contract. A generated record's `id` must be handled separately from ordinary fields, because SurrealDB owns it.

## Constraints and compatibility

- Support a Zod construct only when the generated database rule has understood semantics. Differences in regex engines, string length counting, numeric values, dates, or default timing must be tested and documented. If equivalence cannot be established for a construct, reject it in the initial release.
- Reject arbitrary `.refine()`, `.superRefine()`, `.transform()`, `.preprocess()`, coercion, async validation, functions, symbols, maps, sets, and custom Zod validators unless a later release adds a specific mapping. Do not drop refinements silently.
- Read each default getter once per generation, including callback defaults, and emit its serializable result as a static database DEFAULT. Callback defaults may execute user code and produce different SQL across generations. Never emit a database-side callback. Reject transforms and defaults whose values do not match the parsed output contract.
- Do not silently turn unknown types into SurrealDB `any`, or a typed object into `FLEXIBLE`.
- Escape and quote table, field, and index identifiers and literal values safely. Reject invalid metadata before emitting SQL.
- Generate the same bytes for equivalent input, independent of object registration order where dependencies permit. Report cyclic or missing table references.
- Keep a machine-readable manifest of what was generated so downstream tooling can inspect it without parsing SurrealQL text.

## Schema evolution

Without a current schema snapshot, generate a complete schema for a fresh database. With `generateSurrealSchema(tables, { current })`, compare the desired definitions to the single result object returned by the exported `SCHEMA_INFO_QUERY`. The application owns inspection and execution; the library never executes queries.

Migration mode assumes the initial schema was generated by zod-to-surreal and has not been manually modified. It does not adopt arbitrary schemas. Validate the complete snapshot and compatibility level 4, normalize known database formatting, and reject unsupported metadata. New tables, optional fields, and ordinary/unique indexes are supported. Unchanged definitions produce no statements, and a complete no-op returns an empty SurrealQL string. The application must skip execution when SQL is empty.

Existing fields may be widened only when the generator proves that every previously accepted value remains accepted without changing its stored representation. Support optional/nullable/nullish wrappers, retained scalar union alternatives, enum expansion (also in arrays), and provably relaxed numeric/date or length bounds. Emit DEFINE FIELD OVERWRITE without row transformations. Default changes, narrowing, object-shape changes, coercive numeric type changes, and unproven changes require a manual migration. Existing index definitions also require a manual migration to change. Adding required fields to an existing table requires a manual backfill, including fields with defaults, because inspection does not read existing records. Omitted tables, fields, and indexes are preserved with warnings; do not infer renames or delete data. Unsupported changes fail without partial SQL.

Document a single caller-owned flow that works for both a database with no tables and an existing generated schema: query the snapshot, generate the delta, then execute nonempty SQL in an application-owned transaction. The supported engine accepts inspection of an empty database without a schema-existence check. A new unique index can fail on duplicate data, so verify transaction rollback. No automatic data transformation, migration history, concurrency locking, or stale-snapshot detection is provided. The returned manifest describes the requested schema, not preserved definitions outside that request.

## Verification and acceptance

The package is ready for its first consumer when all of the following hold:

1. A fixture containing multiple tables, nested objects, arrays, optional and nullable fields, literals, a tagged union, constraints, record links, and ordinary/unique indexes compiles into deterministic SurrealQL.
2. The output executes against the pinned SurrealDB version using an embedded engine. A valid parsed Zod value can be inserted and read back; representative invalid values are rejected by both Zod and SurrealDB.
3. Unsupported constructs fail generation with an exact field path and no usable partial SurrealQL.
4. Tests cover escaping, `NONE` versus `NULL`, strict nested objects, defaults, integer bounds, and record-link representation.
5. The published package has TypeScript declarations, a README with a working example, a support matrix, the pinned compatibility range, and a clear statement that generation does not apply migrations.

## Design references

- Zod's JSON Schema conversion documents representable and unrepresentable constructs: https://zod.dev/json-schema
- SurrealDB's `DEFINE TABLE`, `DEFINE FIELD`, and `DEFINE INDEX` syntax and semantics: https://surrealdb.com/docs/reference/query-language/statements/define/table , https://surrealdb.com/docs/reference/query-language/statements/define/field , https://surrealdb.com/docs/reference/query-language/statements/define/indexes
- SurrealDB literal and union types: https://surrealdb.com/docs/reference/query-language/language-primitives/data-types
- Prior art in the reverse direction: https://github.com/sebastianwessel/surrealdb-client-generator
- Runtime validators for SurrealDB SDK values, not a schema generator: https://github.com/Astrolaxis/surrealdb-zod
