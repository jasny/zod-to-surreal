import { createNodeEngines } from "@surrealdb/node";
import { RecordId, Surreal } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import { defineTable, generateSurrealSchema, SchemaGenerationError } from "../src/index.js";

test("generates stable tables and fields with a manifest", () => {
  const a = defineTable({ name: "a", schema: z.object({ z: z.string(), a: z.string() }) });
  const b = defineTable({ name: "b", schema: z.strictObject({}) });
  const result = generateSurrealSchema([b, a]);
  expect(result).toEqual(generateSurrealSchema([a, b]));
  expect(result.surql).toBe(
    "DEFINE TABLE a SCHEMAFULL;\nDEFINE FIELD a ON TABLE a TYPE string;\nDEFINE FIELD z ON TABLE a TYPE string;\nDEFINE TABLE b SCHEMAFULL;\n",
  );
  expect(result.manifest.tables[0]?.fields).toEqual([
    { path: ["a"], type: "string", assertions: [] },
    { path: ["z"], type: "string", assertions: [] },
  ]);
  expect(generateSurrealSchema([]).surql).toBe("");
});

test.each([
  z.bigint(),
  z.string().startsWith("a"),
  z.string().refine(() => true),
  z.coerce.string(),
  z.email(),
  z.string().transform((s) => s),
])("rejects unsupported constructs with no partial SQL: %s", (schema) => {
  try {
    generateSurrealSchema([defineTable({ name: "user", schema: z.object({ bad: schema }) })]);
    expect.fail("Expected compilation to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaGenerationError);
    expect((error as SchemaGenerationError).diagnostics[0]).toMatchObject({
      table: "user",
      path: ["bad"],
      severity: "error",
    });
    expect(error).not.toHaveProperty("surql");
  }
});

test("rejects duplicate tables, reserved id fields, catchalls and invalid identifiers", () => {
  const table = defineTable({ name: "user", schema: z.object({}) });
  expect(() => generateSurrealSchema([table, table])).toThrow("Duplicate table");
  expect(() => generateSurrealSchema([{ name: "", schema: z.object({}) }])).toThrow("identifier");
  expect(() =>
    generateSurrealSchema([{ name: "user", schema: z.object({ id: z.string() }) }]),
  ).toThrow("SurrealDB owns");
  expect(() =>
    generateSurrealSchema([{ name: "user", schema: z.object({}).passthrough() }]),
  ).toThrow("catchall");
  expect(() =>
    generateSurrealSchema([{ name: "user", schema: z.object({}).refine(() => true) }]),
  ).toThrow("custom checks");
  expect(() =>
    generateSurrealSchema([{ name: "user", schema: z.object({ "\u0000": z.string() }) }]),
  ).toThrow("identifier");
});

test("generated SQL executes and safely quotes unusual identifiers", async () => {
  const table = defineTable({
    name: "user; DROP TABLE other",
    schema: z.object({ "a.b": z.string(), "tick`slash\\": z.string() }),
  });
  const db = new Surreal({ engines: createNodeEngines() });
  try {
    await db.connect("mem://");
    await db.use({ namespace: "test", database: "test" });
    await db.query(generateSurrealSchema([table]).surql);
    const value = table.schema.parse({ "a.b": "Ada", "tick`slash\\": "safe", ignored: true });
    const id = new RecordId(table.name, "one");
    await db.create(id).content(value);
    expect(await db.select(id)).toEqual({ id, ...value });
    await expect(
      db.create(new RecordId(table.name, "invalid")).content({ "a.b": 1 }),
    ).rejects.toThrow();
  } finally {
    await db.close();
  }
});
