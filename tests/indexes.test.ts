import { RecordId } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import { defineTable, generateSurrealSchema, type TableDefinition } from "../src/index.js";
import { withDatabase } from "./database.js";

const schema = z.object({
  tenant: z.string(),
  email: z.string(),
  profile: z.object({ "display.name": z.string() }),
});

test("ordinary and composite unique indexes execute and enforce uniqueness", async () => {
  const table = defineTable({
    name: "user",
    schema,
    indexes: [
      { name: "tenant_email", fields: ["tenant", "email"], unique: true },
      { name: "profile; DROP TABLE user", fields: [["profile", "display.name"]] },
    ],
  });
  const result = generateSurrealSchema([table]);
  expect(result).toEqual(
    generateSurrealSchema([{ ...table, indexes: [...table.indexes].reverse() }]),
  );
  expect(result.manifest.tables[0]?.indexes).toHaveLength(2);
  await withDatabase(result.surql, async (db) => {
    const content = { tenant: "a", email: "ada@example.com", profile: { "display.name": "Ada" } };
    await db.create(new RecordId("user", "one")).content(content);
    await db.create(new RecordId("user", "two")).content({ ...content, tenant: "b" });
    await expect(db.create(new RecordId("user", "three")).content(content)).rejects.toThrow();
  });
});

test.each([
  [{ name: "idx", fields: [] }],
  [{ name: "", fields: ["email"] }],
  [{ name: "idx", fields: ["missing"] }],
  [{ name: "idx", fields: ["email", "email"] }],
  [
    { name: "idx", fields: ["email"] },
    { name: "idx", fields: ["tenant"] },
  ],
  [{ name: "idx", fields: [[]] }],
  [{ name: "idx", fields: ["email"], unique: "true" }],
  [{ name: "idx", fields: ["email"], ignored: true }],
])("invalid index metadata fails before emitting SQL: %j", (...indexes) => {
  expect(() =>
    generateSurrealSchema([{ name: "user", schema, indexes } as unknown as TableDefinition]),
  ).toThrow();
});

test("invalid table metadata does not silently lose options", () => {
  expect(() =>
    generateSurrealSchema([{ name: "user", schema, ignored: true } as unknown as TableDefinition]),
  ).toThrow("Expected name");
  for (const value of [null, {}, { name: "user", schema: { _zod: {} } }]) {
    expect(() => generateSurrealSchema([value as unknown as TableDefinition])).toThrow(
      "Expected name",
    );
  }
  expect(() => generateSurrealSchema({} as unknown as TableDefinition[])).toThrow(
    "Expected an array",
  );
});
