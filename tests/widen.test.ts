import { RecordId } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  generateSurrealSchema,
  SCHEMA_INFO_QUERY,
  SchemaGenerationError,
  surrealDate,
  toSurrealRecord,
} from "../src/index.js";
import { withDatabase } from "./database.js";

test.each([
  {
    before: z.string().min(2),
    after: z.string().min(2).optional(),
    old: ["ab"],
    added: [undefined],
  },
  { before: z.string().min(2), after: z.string().min(2).nullable(), old: ["ab"], added: [null] },
  {
    before: z.int().min(0),
    after: z.int().min(0).nullish(),
    old: [0, 42],
    added: [undefined, null],
  },
  { before: z.enum(["a", "b"]), after: z.enum(["a", "b", "c"]), old: ["a", "b"], added: ["c"] },
  {
    before: z.string(),
    after: z.union([z.boolean(), z.string()]),
    old: ["123", "text"],
    added: [true],
  },
  {
    before: z.string(),
    after: z.union([z.number(), z.string()]),
    old: ["123", "1.5", "text"],
    added: [2],
  },
  {
    before: z.string().min(2).default("ab"),
    after: z.string().min(2).optional().default("ab"),
    old: ["ab"],
    added: [],
  },
  {
    before: z.int().min(0),
    after: z.union([z.string(), z.int().min(0)]),
    old: [0, 1],
    added: ["text"],
  },
  {
    before: z.number().min(0),
    after: z.union([z.string(), z.number().min(0)]),
    old: [0, 1.5],
    added: ["text"],
  },
  {
    before: z.string().min(2).optional(),
    after: z.string().min(1).nullish(),
    old: [undefined, "ab"],
    added: [null, "a"],
  },
  {
    before: z.number().min(1).max(10),
    after: z.number().min(0).max(20),
    old: [1, 5.5, 10],
    added: [0, 20],
  },
  {
    before: z.number().gt(0).lt(10),
    after: z.number().min(0).max(10),
    old: [0.5, 9.5],
    added: [0, 10],
  },
  {
    before: z.string().length(2),
    after: z.string().min(1).max(3),
    old: ["ab", "😀a"],
    added: ["a", "abc"],
  },
  { before: z.string().regex(/^[a-z]+$/), after: z.string(), old: ["ab"], added: ["123"] },
  {
    before: z.union([z.string().min(3), z.string().max(1)]),
    after: z.union([z.string().min(2), z.string().max(1)]),
    old: ["", "a", "abc"],
    added: ["ab"],
  },
  {
    before: z.object({ name: z.string().min(2) }),
    after: z.object({ name: z.string().min(1) }),
    old: [{ name: "ab" }],
    added: [{ name: "a" }],
  },
  {
    before: surrealDate().min(new Date("2024-01-01T00:00:00Z")),
    after: surrealDate().min(new Date("2023-01-01T00:00:00Z")),
    old: [new Date("2024-01-01T00:00:00Z")],
    added: [new Date("2023-01-01T00:00:00Z")],
  },
  {
    before: z.array(z.string()).min(2),
    after: z.array(z.string()).min(1).optional(),
    old: [["a", "b"]],
    added: [undefined, ["a"]],
  },
  {
    before: z.array(z.enum(["a"])),
    after: z.array(z.enum(["a", "b"])),
    old: [["a"], []],
    added: [["b"]],
  },
  {
    before: z.object({ name: z.string().min(1) }),
    after: z.object({ name: z.string().min(1) }).optional(),
    old: [{ name: "Ada" }],
    added: [undefined],
  },
])(
  "proven widening preserves stored values and becomes a no-op: $before -> $after",
  async ({ before, after, old, added }) => {
    const previous = { name: "sample", schema: z.object({ value: before }) };
    const next = { name: "sample", schema: z.object({ value: after }) };
    await withDatabase(generateSurrealSchema([previous]).surql, async (db) => {
      const rows = [];
      for (const [index, value] of old.entries()) {
        const id = new RecordId("sample", `old-${index}`);
        await db.create(id).content(toSurrealRecord(previous, { value }));
        rows.push(await db.select(id));
      }
      const [current] = await db.query(SCHEMA_INFO_QUERY);
      const numericId = new RecordId("sample", "old-0");
      const [integerBefore] = await db.query(
        "RETURN type::is_int((SELECT VALUE value FROM ONLY $id));",
        { id: numericId },
      );
      const plan = generateSurrealSchema([next], { current });
      expect(plan.surql).toContain("DEFINE FIELD OVERWRITE");
      expect(plan.surql).not.toContain("MIGRATE EXISTING ROWS");
      await db.query(`BEGIN TRANSACTION;\n${plan.surql}\nCOMMIT TRANSACTION;`);
      for (const [index, row] of rows.entries())
        expect(await db.select(new RecordId("sample", `old-${index}`))).toEqual(row);
      const [integerAfter] = await db.query(
        "RETURN type::is_int((SELECT VALUE value FROM ONLY $id));",
        { id: numericId },
      );
      expect(integerAfter).toBe(integerBefore);
      for (const [index, value] of added.entries()) {
        expect(previous.schema.safeParse({ value }).success).toBe(false);
        const id = new RecordId("sample", `new-${index}`);
        await db.create(id).content(toSurrealRecord(next, { value }));
      }
      const [updated] = await db.query(SCHEMA_INFO_QUERY);
      expect(generateSurrealSchema([next], { current: updated }).surql).toBe("");
    });
  },
);

test.each([
  [z.string().optional(), z.string()],
  [z.string().nullish(), z.string().optional()],
  [z.string().min(1), z.string().min(2)],
  [z.number().min(0), z.number().gt(0)],
  [z.number().max(10), z.number().lt(10)],
  [z.enum(["a", "b"]), z.enum(["a"])],
  [z.int(), z.number()],
  [z.literal([1, 2]), z.int()],
  [z.enum(["a", "b"]), z.string().min(1)],
  [z.enum(["a", "b"]), z.string()],
  [z.int(), z.union([z.int(), z.number()])],
  [z.string().regex(/^a+$/), z.string().regex(/^b+$/)],
  [z.string().default("a"), z.string().optional().default("b")],
  [z.object({ a: z.string() }), z.object({ a: z.string().optional() })],
])(
  "narrowing, representation changes, and unproven changes fail: %s -> %s",
  async (before, after) => {
    const previous = { name: "sample", schema: z.object({ value: before }) };
    await withDatabase(generateSurrealSchema([previous]).surql, async (db) => {
      const [current] = await db.query(SCHEMA_INFO_QUERY);
      expect(() =>
        generateSurrealSchema(
          [{ name: "sample", schema: z.object({ value: after, safe: z.string().optional() }) }],
          { current },
        ),
      ).toThrow(SchemaGenerationError);
      const [unchanged] = await db.query(SCHEMA_INFO_QUERY);
      expect(unchanged).toEqual(current);
    });
  },
);

test("widening an indexed field retains its index and uniqueness", async () => {
  const previous = {
    name: "sample",
    schema: z.object({ value: z.string().min(1) }),
    indexes: [{ name: "unique_value", fields: ["value"], unique: true }],
  };
  const next = { ...previous, schema: z.object({ value: z.string().min(1).optional() }) };
  await withDatabase(generateSurrealSchema([previous]).surql, async (db) => {
    await db.create(new RecordId("sample", "old")).content({ value: "existing" });
    const [current] = await db.query(SCHEMA_INFO_QUERY);
    const plan = generateSurrealSchema([next], { current });
    expect(plan.surql).not.toContain("DEFINE INDEX");
    expect(plan.surql).not.toContain("REMOVE INDEX");
    await db.query(plan.surql);
    await expect(
      db.create(new RecordId("sample", "duplicate")).content({ value: "existing" }),
    ).rejects.toThrow();
    await db.create(new RecordId("sample", "missing")).content({});
    const [updated] = await db.query(SCHEMA_INFO_QUERY);
    expect(generateSurrealSchema([next], { current: updated }).surql).toBe("");
  });
});
