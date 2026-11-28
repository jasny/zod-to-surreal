import { RecordId } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import { defineTable, generateSurrealSchema, recordLink } from "../src/index.js";
import { withDatabase } from "./database.js";

test("record links preserve SDK RecordId values and enforce table and id representation", async () => {
  const User = defineTable({ name: "user", schema: z.object({ name: z.string() }) });
  const link = recordLink("user");
  const Post = defineTable({
    name: "post",
    schema: z.object({ author: link, reviewers: z.array(link).optional() }),
  });
  const result = generateSurrealSchema([Post, User]);
  expect(result.manifest.tables.map((table) => table.name)).toEqual(["user", "post"]);
  expect(result).toEqual(generateSurrealSchema([User, Post]));
  await withDatabase(result.surql, async (db) => {
    const author = new RecordId("user", "ada");
    await db.create(author).content(User.schema.parse({ name: "Ada" }));
    const id = new RecordId("post", "one");
    const value = Post.schema.parse({ author, reviewers: [new RecordId("user", 42)] });
    await db.create(id).content(value);
    expect(await db.select(id)).toEqual({ id, ...value });
    for (const bad of [
      "user:ada",
      new RecordId("post", "one"),
      new RecordId("user", ""),
      new RecordId("user", { a: "b" }),
      new RecordId("user", Number.MAX_SAFE_INTEGER + 1),
    ]) {
      expect(link.safeParse(bad).success).toBe(false);
      await expect(
        db.create(new RecordId("post", "bad")).content({ author: bad }),
      ).rejects.toThrow();
    }
  });
});

test("missing and cyclic table dependencies fail; arbitrary custom schemas are not links", () => {
  const a = defineTable({ name: "a", schema: z.object({ other: recordLink("b") }) });
  expect(() => generateSurrealSchema([a])).toThrow("Missing referenced table: b");
  const b = defineTable({ name: "b", schema: z.object({ other: recordLink("a") }) });
  expect(() => generateSurrealSchema([a, b])).toThrow("Cyclic table references");
  expect(() =>
    generateSurrealSchema([{ name: "x", schema: z.object({ value: z.custom(() => true) }) }]),
  ).toThrow("Unsupported Zod construct");
  expect(() =>
    generateSurrealSchema([
      { name: "x", schema: z.object({ value: recordLink("x").refine(() => true) }) },
    ]),
  ).toThrow();
  expect(() => recordLink("")).toThrow();
});

test("missing nested links report their exact source path in diagnostics and the manifest", () => {
  const source = defineTable({
    name: "source",
    schema: z.object({ nested: z.object({ members: z.array(recordLink("target")) }) }),
  });
  const target = defineTable({ name: "target", schema: z.object({ name: z.string() }) });
  const result = generateSurrealSchema([source, target]);
  expect(result.manifest.tables[1]?.fields[0]?.references).toEqual([
    { table: "target", path: ["nested", "members", "*"] },
  ]);
  try {
    generateSurrealSchema([source]);
    expect.fail("Expected a missing table error");
  } catch (error) {
    expect(error).toMatchObject({
      diagnostics: [
        {
          table: "source",
          path: ["nested", "members", "*"],
          construct: "record",
          severity: "error",
          reason: "Missing referenced table: target",
        },
      ],
    });
  }
});
