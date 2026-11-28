import { RecordId } from "surrealdb";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { withDatabase } from "./database.js";

test("static defaults are applied by the database and invalid overrides fail", async () => {
  const schema = z.object({
    name: z.string().min(2).default("Ada"),
    active: z.boolean().default(false),
    tags: z.array(z.string()).default(["one"]),
  });
  const result = generateSurrealSchema([{ name: "sample", schema }]);
  await withDatabase(result.surql, async (db) => {
    const id = new RecordId("sample", "one");
    await db.create(id).content({});
    expect(await db.select(id)).toEqual({ id, ...schema.parse({}) });
    await expect(db.create(new RecordId("sample", "bad")).content({ name: "a" })).rejects.toThrow();
  });
});

test("a shared default getter is read once per generation and snapshots may change", () => {
  let counter = 0;
  const getter = vi.fn(() => ++counter);
  const value = z.number().default(getter);
  const tables = [{ name: "sample", schema: z.object({ a: value, b: value }) }];
  const first = generateSurrealSchema(tables);
  expect(getter).toHaveBeenCalledTimes(1);
  expect(first.manifest.tables[0]?.fields.map((field) => field.default)).toEqual([1, 1]);
  expect(generateSurrealSchema(tables).surql).not.toBe(first.surql);
  expect(getter).toHaveBeenCalledTimes(2);
});

test("defaults reject unsupported serialization, invalid outputs, nested defaults, and throwing getters", () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }]);
  for (const value of [
    z.string().min(2).default("a"),
    z.number().default(Infinity),
    z.number().default(-0),
    z.string().default(undefined as unknown as string),
    z.object({ name: z.string() }).default({ name: "Ada", extra: true } as { name: string }),
    z.object({ value: z.string().default("a") }),
    z.string().default(() => {
      throw new Error("broken getter");
    }),
    z
      .string()
      .default("a")
      .refine(() => true),
    z.string().default("a").optional(),
  ])
    expect(() => compile(value)).toThrow();
  expect(() =>
    compile(z.record(z.string(), z.string()).default(cyclic as Record<string, string>)),
  ).toThrow();
});

test("large numeric defaults stay JavaScript numbers after a database round-trip", async () => {
  const result = generateSurrealSchema([
    { name: "sample", schema: z.object({ value: z.number().default(1e20) }) },
  ]);
  await withDatabase(result.surql, async (db) => {
    const id = new RecordId("sample", "one");
    await db.create(id).content({});
    expect(await db.select(id)).toEqual({ id, value: 1e20 });
  });
});

test("object, dictionary, nullable, and array defaults are safely serialized", async () => {
  const schema = z.object({
    object: z
      .object({ text: z.string(), score: z.number() })
      .default({ text: '"; DROP TABLE sample; --\\\n', score: 1e20 }),
    dictionary: z.record(z.string(), z.string()).default({ "a.b": "value" }),
    nullable: z.string().nullable().default(null),
    array: z.array(z.number()).default([1e20, 0.5]),
  });
  const result = generateSurrealSchema([{ name: "sample", schema }]);
  await withDatabase(result.surql, async (db) => {
    const id = new RecordId("sample", "one");
    await db.create(id).content({});
    expect(await db.select(id)).toEqual({ id, ...schema.parse({}) });
  });
});

test("callback results with accessors or foreign prototypes fail without reading accessors", () => {
  const accessor = vi.fn(() => "unexpected");
  const value = Object.defineProperty({}, "name", { enumerable: true, get: accessor });
  const compile = (fallback: () => { name: string }) =>
    generateSurrealSchema([
      {
        name: "sample",
        schema: z.object({ value: z.object({ name: z.string() }).default(fallback) }),
      },
    ]);
  expect(() => compile(() => value as { name: string })).toThrow("accessors");
  expect(accessor).not.toHaveBeenCalled();
  class Foreign {
    name = "Ada";
  }
  expect(() => compile(() => new Foreign())).toThrow("plain JSON object");
});
