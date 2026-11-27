import { createNodeEngines } from "@surrealdb/node";
import { RecordId, Surreal } from "surrealdb";
import { expect } from "vitest";
import { z } from "zod";
import { defineTable, generateSurrealSchema } from "../src/index.js";

export async function withDatabase(
  sql: string,
  run: (db: Surreal) => Promise<void>,
): Promise<void> {
  const db = new Surreal({ engines: createNodeEngines() });
  try {
    await db.connect("mem://");
    await db.use({ namespace: "test", database: "test" });
    await db.query(sql);
    await run(db);
  } finally {
    await db.close();
  }
}

export async function parity(
  schema: z.ZodType,
  valid: readonly unknown[],
  invalid: readonly unknown[],
): Promise<void> {
  const table = defineTable({ name: "sample", schema: z.object({ value: schema }) });
  await withDatabase(generateSurrealSchema([table]).surql, async (db) => {
    let count = 0;
    for (const value of valid) {
      const id = new RecordId("sample", String(count++));
      const parsed = table.schema.parse({ value });
      await db.create(id).content(parsed);
      expect(await db.select(id)).toEqual({
        id,
        ...Object.fromEntries(Object.entries(parsed).filter(([, entry]) => entry !== undefined)),
      });
    }
    for (const value of invalid) {
      expect(table.schema.safeParse({ value }).success).toBe(false);
      await expect(
        db.create(new RecordId("sample", String(count++))).content({ value }),
      ).rejects.toThrow();
    }
  });
}
