import { RecordId } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema, SchemaGenerationError } from "../src/index.js";
import { parity, withDatabase } from "./database.js";

test.each([
  {
    schema: z.object({ name: z.string().min(2), age: z.int().optional() }),
    valid: [{ name: "Ada" }, { name: "Ada", age: 42 }, { name: "Ada", extra: true }],
    invalid: [{ name: "A" }, {}, { name: "Ada", age: 0.5 }, null],
  },
  {
    schema: z.strictObject({ name: z.string() }),
    valid: [{ name: "Ada" }],
    invalid: [{ name: "Ada", extra: true }],
  },
  {
    schema: z
      .object({ profile: z.object({ "display.name": z.string().min(2) }).nullable() })
      .optional(),
    valid: [undefined, { profile: null }, { profile: { "display.name": "Ada" } }],
    invalid: [{}, { profile: { "display.name": "A" } }],
  },
  {
    schema: z.array(z.object({ score: z.number().min(0) })),
    valid: [[], [{ score: 0 }, { score: 2 }]],
    invalid: [[{ score: -1 }], [{ score: 0 }, { score: -1 }]],
  },
])(
  "nested objects preserve exact shapes and constraints: $schema",
  async ({ schema, valid, invalid }) => {
    await parity(schema, valid, invalid);
  },
);

test("nested object database types reject unknown properties", async () => {
  const result = generateSurrealSchema([
    { name: "sample", schema: z.object({ value: z.object({ name: z.string() }) }) },
  ]);
  await withDatabase(result.surql, async (db) => {
    await expect(
      db.create(new RecordId("sample", "one")).content({ value: { name: "Ada", unknown: true } }),
    ).rejects.toThrow();
  });
});

test("nested unsupported constructs preserve exact paths and recursive objects fail", () => {
  for (const value of [
    z.object({ bad: z.bigint() }),
    z.object({}).passthrough(),
    z.object({}).refine(() => true),
    z.object({ "\u0000": z.string() }),
  ]) {
    expect(() => generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }])).toThrow(
      SchemaGenerationError,
    );
  }
  const Recursive = z.object({
    get self(): z.ZodType {
      return Recursive;
    },
  });
  expect(() => generateSurrealSchema([{ name: "sample", schema: Recursive }])).toThrow(
    "Recursive schemas",
  );
});
