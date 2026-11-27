import { RecordId } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  defineTable,
  fromSurrealRecord,
  generateSurrealSchema,
  recordLink,
  SchemaGenerationError,
  surrealDate,
  toSurrealRecord,
} from "../src/index.js";
import { withDatabase } from "./database.js";

const Team = defineTable({ name: "team", schema: z.object({ name: z.string().min(1) }) });
const User = defineTable({
  name: "user",
  schema: z.object({
    name: z.string().min(1).max(100),
    email: z.email().optional(),
    age: z.int().min(0).nullable(),
    tags: z.array(z.string().min(1)).min(1),
    profile: z.object({ displayName: z.string().min(1) }).optional(),
    state: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("active"), score: z.number().min(0).max(1) }),
      z.object({ kind: z.literal("disabled"), reason: z.enum(["manual", "expired"]) }),
    ]),
    preferences: z.record(z.string(), z.boolean()),
    role: z.enum(["reader", "writer"]).default("reader"),
    created: surrealDate(),
    exact: z.iso.datetime({ precision: 9 }),
    team: recordLink("team"),
    reviewers: z.array(recordLink("team")).optional(),
  }),
  indexes: [
    { name: "email_unique", fields: ["email"], unique: true },
    { name: "team_name", fields: ["team", "name"], unique: true },
    { name: "profile_name", fields: [["profile", "displayName"]] },
  ],
});

test("the first-consumer fixture compiles deterministically and round-trips parsed data", async () => {
  const result = generateSurrealSchema([User, Team]);
  expect(result).toEqual(generateSurrealSchema([Team, User]));
  expect(result.manifest.tables.map((table) => table.name)).toEqual(["team", "user"]);
  expect(JSON.parse(JSON.stringify(result.manifest))).toEqual(result.manifest);
  const value = {
    name: "Ada",
    email: "ada@example.com",
    age: null,
    tags: ["admin"],
    profile: { displayName: "Ada" },
    state: { kind: "active" as const, score: 0.5 },
    preferences: { darkMode: true },
    created: new Date("2024-02-29T12:00:00Z"),
    exact: "2024-02-29T12:00:00.123456789Z",
    team: new RecordId("team", "engineering"),
    reviewers: [new RecordId("team", "engineering")],
    ignored: true,
  };
  await withDatabase(result.surql, async (db) => {
    await db.create(value.team).content(toSurrealRecord(Team, { name: "Engineering" }));
    const id = new RecordId("user", "ada");
    const wire = toSurrealRecord(User, value);
    await db.create(id).content(wire);
    expect(fromSurrealRecord(User, await db.select(id))).toEqual(User.schema.parse(value));

    const changes = [
      { name: "" },
      { email: "invalid" },
      { age: -1 },
      { age: 1.5 },
      { tags: [] },
      { tags: [""] },
      { profile: { displayName: "" } },
      { state: { kind: "active", score: 2 } },
      { state: { kind: "disabled", reason: "other" } },
      { preferences: { darkMode: "yes" } },
      { team: new RecordId("user", "ada") },
    ];
    for (const [index, change] of changes.entries()) {
      expect(User.schema.safeParse({ ...value, ...change }).success).toBe(false);
      await expect(
        db.create(new RecordId("user", `bad-${index}`)).content({ ...wire, ...change }),
      ).rejects.toThrow();
    }
    await expect(
      db.create(new RecordId("user", "extra")).content({ ...wire, unknown: true }),
    ).rejects.toThrow();
    await expect(db.create(new RecordId("user", "duplicate")).content(wire)).rejects.toThrow();
  });
});

test.each([
  z.any(),
  z.unknown(),
  z.never(),
  z.undefined(),
  z.void(),
  z.bigint(),
  z.symbol(),
  z.map(z.string(), z.string()),
  z.set(z.string()),
  z.tuple([z.string()]),
  z.lazy(() => z.string()),
  z.promise(z.string()),
  z.intersection(z.string(), z.string()),
  z.preprocess((value) => value, z.string()),
  z.string().catch("fallback"),
  z.string().transform(async (value) => value),
  z.string().refine(async () => true),
  z.string().superRefine(() => {}),
  z.custom(() => true),
  z.stringFormat("custom", () => true),
])("unsupported schema produces a typed exact-path error: %s", (value) => {
  try {
    generateSurrealSchema([
      {
        name: "sample",
        schema: z.object({ valid: z.string(), nested: z.object({ values: z.array(value) }) }),
      },
    ]);
    expect.fail("Expected compilation to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaGenerationError);
    expect((error as SchemaGenerationError).diagnostics[0]).toMatchObject({
      table: "sample",
      path: ["nested", "values", "*"],
      severity: "error",
    });
    expect(error).not.toHaveProperty("surql");
  }
});
