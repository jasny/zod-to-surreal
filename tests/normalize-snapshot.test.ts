import { expect, test } from "vitest";
import { z } from "zod";
import {
  defineTable,
  generateSurrealSchema,
  recordLink,
  SCHEMA_INFO_QUERY,
  surrealDate,
} from "../src/index.js";
import { normalizeExpression } from "../src/normalize/expression.js";
import { normalizeKind, normalizePath } from "../src/normalize/kind.js";
import { fieldPath } from "../src/render.js";
import { literal } from "../src/sql.js";
import { withDatabase } from "./database.js";

test("all supported generated field shapes normalize identically after engine round-trip", async () => {
  const targetName = "target;`\\⟩";
  const fields = {
    "display.name": z.string().min(2).max(9),
    "tick`slash\\😀": z.literal('"\n\u0000😀'),
    flags: z.boolean(),
    unionArrays: z.union([z.array(z.literal("a")), z.array(z.number().min(1))]),
    unionObjectsArrays: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("a"), items: z.array(z.string()) }),
      z.object({ kind: z.literal("b"), items: z.array(z.number()) }),
    ]),
    optionalArray: z.array(z.string()).optional(),
    repeatedNullable: z.string().nullable().nullish(),
    objectArray: z.object({ items: z.array(z.number()) }),

    number: z.number().positive().max(1e20),
    integer: z.int().min(0),
    literal: z.literal([1e20, "a", true, null]),
    arr: z.array(z.object({ "a.b": z.string().regex(/^[a-z]+$/), n: z.int().min(0) })).min(1),
    arrays: z.array(z.array(z.string().min(1).nullable())),
    nested: z.object({ name: z.string().max(3) }).nullish(),
    choice: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("x"), num: z.number().min(0) }),
      z.object({ kind: z.literal("y"), txt: z.string() }),
    ]),
    date: surrealDate(),
    iso: z.iso.datetime({ precision: 9 }),
    role: z.enum(["a", "b"]).default("a"),
    config: z.object({ a: z.string(), n: z.number() }).default({ a: "x", n: 1e20 }),
    dict: z.record(z.string(), z.boolean()),
    link: recordLink(targetName),
    email: z.email(),
    uuid: z.uuid(),
  };
  const definitions = [
    defineTable({
      name: "sample",
      schema: z.object(fields),
      indexes: [{ name: "unusual;index", fields: ["display.name", ["nested", "name"]] }],
    }),
    defineTable({ name: targetName, schema: z.object({}) }),
  ];
  const result = generateSurrealSchema(definitions);
  await withDatabase(result.surql, async (db) => {
    const [current] =
      await db.query<
        [
          {
            tables: {
              name: string;
              definition: {
                fields: { name: string; kind: string; assert?: string; default?: string }[];
              };
            }[];
          },
        ]
      >(SCHEMA_INFO_QUERY);
    expect(generateSurrealSchema(definitions, { current })).toMatchObject({
      surql: "",
      diagnostics: [],
    });
    const reordered = {
      ...current,
      tables: [...current.tables].reverse().map((table) => ({
        ...table,
        definition: { ...table.definition, fields: [...table.definition.fields].reverse() },
      })),
    };
    expect(generateSurrealSchema(definitions, { current: reordered })).toMatchObject({
      surql: "",
      diagnostics: [],
    });
    const actual = current.tables.find((table) => table.name === "sample");
    const desired = result.manifest.tables.find((table) => table.name === "sample");
    expect(actual?.definition.fields.length ?? 0).toBeGreaterThanOrEqual(
      desired?.fields.length ?? 0,
    );
    for (const field of desired?.fields ?? []) {
      const stored = actual?.definition.fields.find(
        (entry) => normalizePath(entry.name) === normalizePath(fieldPath(field)),
      );
      expect(stored, field.path.join(".")).toBeDefined();
      expect(normalizeKind(stored?.kind ?? ""), `${field.path.join(".")} type`).toBe(
        normalizeKind(field.type),
      );
      if (field.assertions.length)
        expect(normalizeExpression(stored?.assert ?? ""), `${field.path.join(".")} assertion`).toBe(
          normalizeExpression(field.assertions.join(" AND ")),
        );
      if (Object.hasOwn(field, "default"))
        expect(normalizeExpression(stored?.default ?? ""), `${field.path.join(".")} default`).toBe(
          normalizeExpression(literal(field.default)),
        );
    }
  });
});
