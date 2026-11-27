import { createNodeEngines } from "@surrealdb/node";
import { RecordId, Surreal } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";

test("the pinned embedded engine stores parsed Zod output and preserves RecordId", async () => {
  const db = new Surreal({ engines: createNodeEngines() });

  try {
    await db.connect("mem://");
    await db.use({ namespace: "test", database: "test" });

    expect((await db.version()).version).toBe("surrealdb-4.0.1");

    await db.query(`
      DEFINE TABLE person SCHEMAFULL;
      DEFINE FIELD name ON person TYPE string ASSERT string::len($value) > 0;
    `);

    const schema = z.object({ name: z.string().min(1) });
    const person = schema.parse({ name: "Ada", ignored: true });
    const id = new RecordId("person", "ada");

    await db.create(id).content(person);
    const stored = await db.select<{ name: string }>(id);

    expect(stored).toEqual({ id, name: "Ada" });
    expect(stored?.id).toBeInstanceOf(RecordId);
    expect(schema.safeParse({ name: "" }).success).toBe(false);
    await expect(
      db.create(new RecordId("person", "invalid")).content({ name: "" }),
    ).rejects.toThrow();
  } finally {
    await db.close();
  }
});
