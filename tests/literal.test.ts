import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test.each([
  { schema: z.literal("active"), valid: ["active"], invalid: ["inactive", 1, null, undefined] },
  { schema: z.literal(["a", "b"]), valid: ["a", "b"], invalid: ["c"] },
  { schema: z.literal(1.5), valid: [1.5], invalid: [1, "1.5"] },
  { schema: z.literal(1e20), valid: [1e20], invalid: [1e19, "100000000000000000000"] },
  { schema: z.literal(Number.MAX_VALUE), valid: [Number.MAX_VALUE], invalid: [0] },
  { schema: z.enum({ 0: "A", 1: "B", A: 0, B: 1 }), valid: [0, 1], invalid: ["A", "B", 2] },
  { schema: z.literal(true), valid: [true], invalid: [false, 1] },
  { schema: z.null(), valid: [null], invalid: [undefined, "null"] },
  { schema: z.enum(["b", "a"]), valid: ["a", "b"], invalid: ["c", null] },
  {
    schema: z.literal('"; DROP TABLE sample; --\\\n\u0000😀'),
    valid: ['"; DROP TABLE sample; --\\\n\u0000😀'],
    invalid: ["other"],
  },
])("literal and enum types preserve exact values: $schema", async ({ schema, valid, invalid }) => {
  await parity(schema, valid, invalid);
});

test("literal order is stable and unsafe literal values fail", () => {
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }]);
  expect(compile(z.enum(["b", "a"]))).toEqual(compile(z.enum(["a", "b"])));
  for (const value of [
    z.literal(undefined),
    z.literal(1n),
    z.literal("\ud800"),
    z.enum([]),
    z.literal("a").refine(() => true),
  ])
    expect(() => compile(value)).toThrow();
});
