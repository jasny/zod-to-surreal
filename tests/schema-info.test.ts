import { RecordId } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import { defineTable, generateSurrealSchema, SCHEMA_INFO_QUERY } from "../src/index.js";
import { withDatabase } from "./database.js";

test("schema inspection returns one snapshot for an empty database", async () => {
  await withDatabase("RETURN NONE;", async (db) => {
    const results = await db.query(SCHEMA_INFO_QUERY);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ database: { compatibility: 4, tables: [] }, tables: [] });
  });
});

test("schema inspection includes every table, field rule, default, and index without reading records", async () => {
  const unusualName = "team; DELETE user`";
  const tables = [
    defineTable({
      name: "user",
      schema: z.object({
        name: z.string().min(2),
        role: z.enum(["reader", "writer"]).default("reader"),
      }),
      indexes: [{ name: "name_unique", fields: ["name"], unique: true }],
    }),
    defineTable({ name: unusualName, schema: z.object({ label: z.string() }) }),
  ];
  await withDatabase(generateSurrealSchema(tables).surql, async (db) => {
    const secret = "private record content";
    await db.create(new RecordId("user", "one")).content({ name: secret });
    const results = await db.query(SCHEMA_INFO_QUERY);
    expect(results).toHaveLength(1);
    const current = results[0];
    expect(current).toHaveProperty("tables.length", 2);
    expect(current).toMatchObject({
      database: {
        compatibility: 4,
        tables: expect.arrayContaining([
          expect.objectContaining({ name: "user", schemafull: true }),
          expect.objectContaining({ name: unusualName, schemafull: true }),
        ]),
      },
      tables: expect.arrayContaining([
        expect.objectContaining({
          name: "user",
          definition: expect.objectContaining({
            fields: expect.arrayContaining([
              expect.objectContaining({
                name: "name",
                kind: "string",
                assert: "string::len($value) >= 2",
              }),
              expect.objectContaining({ name: "role", default: "'reader'" }),
            ]),
            indexes: [
              expect.objectContaining({ name: "name_unique", cols: ["name"], index: "UNIQUE" }),
            ],
          }),
        }),
        expect.objectContaining({
          name: unusualName,
          definition: expect.objectContaining({
            fields: [expect.objectContaining({ name: "label", kind: "string" })],
            indexes: [],
          }),
        }),
      ]),
    });
    expect(JSON.stringify(current)).not.toContain(secret);
    expect(await db.select(new RecordId("user", "one"))).toMatchObject({ name: secret });
  });
});
