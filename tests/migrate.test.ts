import { createNodeEngines } from "@surrealdb/node";
import { RecordId, Surreal } from "surrealdb";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import {
  defineTable,
  type GenerationOptions,
  generateSurrealSchema,
  recordLink,
  SCHEMA_INFO_QUERY,
  SchemaGenerationError,
  type TableDefinition,
} from "../src/index.js";
import { withDatabase } from "./database.js";

const User = defineTable({
  name: "user",
  schema: z.object({
    name: z.string().min(1),
    role: z.enum(["reader", "writer"]).default("reader"),
  }),
});

async function inspect(db: Surreal): Promise<unknown> {
  const [current] = await db.query(SCHEMA_INFO_QUERY);
  return current;
}

async function apply(db: Surreal, definitions: readonly TableDefinition[]) {
  const current = await inspect(db);
  const result = generateSurrealSchema(definitions, { current });
  if (result.surql) await db.query(`BEGIN TRANSACTION;\n${result.surql}\nCOMMIT TRANSACTION;`);
  return result;
}

test("the same application flow initializes a new database and skips an unchanged existing schema", async () => {
  const db = new Surreal({ engines: createNodeEngines() });
  try {
    await db.connect("mem://");
    await db.use({ namespace: "migration", database: "brand_new" });
    const empty = await inspect(db);
    expect(empty).toMatchObject({ database: { tables: [] }, tables: [] });
    const plan = generateSurrealSchema([User], { current: empty });
    expect(plan.surql).toBe(generateSurrealSchema([User]).surql);
    expect(await inspect(db)).toEqual(empty);
    await apply(db, [User]);
    const before = await inspect(db);
    const query = vi.spyOn(db, "query");
    const unchanged = await apply(db, [User]);
    expect(unchanged.surql).toBe("");
    expect(unchanged.diagnostics).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(SCHEMA_INFO_QUERY);
    query.mockRestore();
    expect(await inspect(db)).toEqual(before);
    expect(generateSurrealSchema([], { current: empty }).surql).toBe("");
  } finally {
    await db.close();
  }
});

test("adds dependency-ordered tables, optional fields and ordinary/unique indexes to a populated database", async () => {
  const Team = defineTable({ name: "team", schema: z.object({ name: z.string() }) });
  const Updated = defineTable({
    name: "user",
    schema: User.schema.extend({
      nickname: z.string().min(2).optional(),
      team: recordLink("team").optional(),
      settings: z.array(z.object({ name: z.string() })).optional(),
      title: z.string().optional().default("member"),
    }),
    indexes: [
      { name: "nickname", fields: ["nickname"] },
      { name: "name_unique", fields: ["name"], unique: true },
    ],
  });
  await withDatabase(generateSurrealSchema([User]).surql, async (db) => {
    const id = new RecordId("user", "one");
    await db.create(id).content({ name: "Ada" });
    const plan = await apply(db, [Updated, Team]);
    expect(plan.surql).toContain("DEFINE TABLE team SCHEMAFULL");
    expect(plan.surql).not.toContain("DEFINE TABLE user");
    expect(plan.surql).not.toContain("DEFINE FIELD name ON TABLE user");
    expect(plan.surql.indexOf("DEFINE TABLE team")).toBeLessThan(
      plan.surql.indexOf("DEFINE FIELD team"),
    );
    expect(await db.select(id)).toEqual({ id, name: "Ada", role: "reader" });
    await expect(
      db.create(new RecordId("user", "bad")).content({ name: "Other", nickname: "x" }),
    ).rejects.toThrow();
    await expect(
      db.create(new RecordId("user", "duplicate")).content({ name: "Ada" }),
    ).rejects.toThrow();
    const nextId = new RecordId("user", "two");
    await db.create(nextId).content({ name: "Other" });
    expect(await db.select(nextId)).toMatchObject({ title: "member" });
    const next = await apply(db, [Team, Updated]);
    expect(next.surql).toBe("");
    expect(next.diagnostics).toEqual([]);
  });
});

test.each([
  z.object({ name: z.string().min(2), role: User.schema.shape.role }),
  z.object({ name: z.number(), role: User.schema.shape.role }),
  z.object({ name: User.schema.shape.name, role: z.enum(["reader", "writer"]).default("writer") }),
  User.schema.extend({ required: z.string() }),
  User.schema.extend({ required: z.string().default("default") }),
  User.schema.extend({ required: z.string().nullable() }),
])("field changes and required additions fail without partial SQL: %s", async (schema) => {
  await withDatabase(generateSurrealSchema([User]).surql, async (db) => {
    const current = await inspect(db);
    try {
      generateSurrealSchema(
        [{ name: "user", schema: schema.extend({ aaa_safe: z.string().optional() }) }],
        { current },
      );
      expect.fail("Expected a manual migration error");
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaGenerationError);
      expect(error).not.toHaveProperty("surql");
      expect(error).toMatchObject({
        diagnostics: [expect.objectContaining({ table: "user", construct: "migration" })],
      });
    }
    expect(await inspect(db)).toEqual(current);
  });
});

test("omitted fields, indexes, and tables are preserved with diagnostics", async () => {
  const original = defineTable({
    name: "user",
    schema: User.schema.extend({ legacy: z.string().optional() }),
    indexes: [{ name: "legacy_index", fields: ["legacy"] }],
  });
  const Legacy = defineTable({ name: "legacy", schema: z.object({ name: z.string() }) });
  await withDatabase(generateSurrealSchema([original, Legacy]).surql, async (db) => {
    const current = await inspect(db);
    const result = generateSurrealSchema([User], { current });
    expect(result.surql).toBe("");
    expect(result.diagnostics).toHaveLength(3);
    expect(result.diagnostics.every((entry) => entry.severity === "warning")).toBe(true);
    expect(await inspect(db)).toEqual(current);
  });
});

test("changing an existing index requires a manual migration", async () => {
  const original = defineTable({ ...User, indexes: [{ name: "idx", fields: ["name"] }] });
  await withDatabase(generateSurrealSchema([original]).surql, async (db) => {
    const current = await inspect(db);
    for (const index of [
      { name: "idx", fields: ["role"] },
      { name: "idx", fields: ["name"], unique: true },
    ]) {
      expect(() => generateSurrealSchema([{ ...User, indexes: [index] }], { current })).toThrow(
        "Changing existing index",
      );
    }
  });
});

test("caller-owned transactions roll back additions when a new unique index fails", async () => {
  await withDatabase(generateSurrealSchema([User]).surql, async (db) => {
    await db.create(new RecordId("user", "one")).content({ name: "same" });
    await db.create(new RecordId("user", "two")).content({ name: "same" });
    const before = await inspect(db);
    const updated = defineTable({
      ...User,
      schema: User.schema.extend({ added: z.string().optional() }),
      indexes: [{ name: "unique_name", fields: ["name"], unique: true }],
    });
    await expect(apply(db, [updated])).rejects.toThrow();
    expect(await inspect(db)).toEqual(before);
  });
});

test("unknown, incomplete, incompatible, or foreign snapshots fail explicitly", async () => {
  await withDatabase(generateSurrealSchema([User]).surql, async (db) => {
    const current = (await inspect(db)) as {
      database: { compatibility: number; tables: unknown[] };
      tables: { name: string; definition: { fields: Record<string, unknown>[] } }[];
    };
    const incompatible = structuredClone(current);
    incompatible.database.compatibility = 3;
    const custom = structuredClone(current);
    if (custom.tables[0]?.definition.fields[0])
      custom.tables[0].definition.fields[0].value = "$value";
    const incomplete = structuredClone(current);
    incomplete.tables = [];
    const duplicate = structuredClone(current);
    duplicate.tables.push(...duplicate.tables);
    for (const value of [
      undefined,
      null,
      {},
      [current],
      incompatible,
      incomplete,
      duplicate,
      custom,
    ])
      expect(() => generateSurrealSchema([User], { current: value })).toThrow(
        SchemaGenerationError,
      );
    for (const options of [null, [], { typo: current }])
      expect(() => generateSurrealSchema([User], options as unknown as GenerationOptions)).toThrow(
        "options",
      );
  });
  await withDatabase(
    "DEFINE TABLE user SCHEMALESS; DEFINE FIELD name ON user TYPE string;",
    async (db) => {
      const current = await inspect(db);
      expect(() => generateSurrealSchema([User], { current })).toThrow("unmodified zod-to-surreal");
    },
  );
});
