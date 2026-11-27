import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test.each([
  {
    schema: z.union([z.string().min(2), z.number().min(10)]),
    valid: ["ab", 10, 12],
    invalid: ["a", 9, true, null],
  },
  { schema: z.union([z.string().min(3), z.string().max(1)]), valid: ["a", "abc"], invalid: ["ab"] },
  {
    schema: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("a"), name: z.string().min(2) }),
      z.object({ kind: z.literal("b"), count: z.int().min(1) }),
    ]),
    valid: [
      { kind: "a", name: "Ada" },
      { kind: "b", count: 1 },
    ],
    invalid: [
      { kind: "a", name: "A" },
      { kind: "b", count: 0 },
      { kind: "a", count: 2 },
      { kind: "c" },
    ],
  },
  {
    schema: z.union([
      z.strictObject({ a: z.string().min(2) }),
      z.strictObject({ b: z.int().min(2) }),
    ]),
    valid: [{ a: "ab" }, { b: 2 }],
    invalid: [{ a: "a" }, { b: 1 }, { a: "ab", b: 2 }],
  },
  {
    schema: z.union([z.array(z.literal("a")), z.array(z.number().min(1))]),
    valid: [[], ["a"], [1, 2]],
    invalid: [["b"], [0], ["a", 1]],
  },
  {
    schema: z.union([z.string().optional(), z.null()]),
    valid: [undefined, null, "a"],
    invalid: [1],
  },
])("union branches preserve their own constraints: $schema", async ({ schema, valid, invalid }) => {
  await parity(schema, valid, invalid);
});

test("union branch order does not change output; custom and empty unions fail", () => {
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }]);
  expect(compile(z.union([z.string(), z.number()]))).toEqual(
    compile(z.union([z.number(), z.string()])),
  );
  expect(() => compile(z.union([]))).toThrow("Empty unions");
  expect(() => compile(z.union([z.string(), z.number()]).refine(() => true))).toThrow(
    "Custom union checks",
  );
});
