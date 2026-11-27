import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test.each([
  {
    schema: z.record(z.string(), z.string().min(2)),
    valid: [{}, { a: "ab", "a.b": "cd" }],
    invalid: [{ a: "a" }, { a: 1 }, []],
  },
  {
    schema: z.record(z.string(), z.object({ score: z.int().min(0) })),
    valid: [{ a: { score: 0 }, b: { score: 1 } }],
    invalid: [{ a: { score: -1 } }, { a: { score: 0 }, b: { score: -1 } }],
  },
  {
    schema: z.record(z.string(), z.array(z.number().min(1))),
    valid: [{}, { a: [1, 2] }],
    invalid: [{ a: [0] }],
  },
])("top-level dictionaries enforce every value: $schema", async ({ schema, valid, invalid }) => {
  await parity(schema, valid, invalid);
});

test("record mappings never become FLEXIBLE and unsupported dictionaries fail", () => {
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }]);
  expect(compile(z.record(z.string(), z.string())).surql).toContain(
    ".* ON TABLE sample TYPE string",
  );
  expect(compile(z.record(z.string(), z.string())).surql).not.toContain("FLEXIBLE");
  for (const value of [
    z.record(z.string(), z.string()).nullish(),
    z.object({ dictionary: z.record(z.string(), z.string()) }),
    z.record(z.string().min(1), z.string()),
    z.record(z.string(), z.string()).refine(() => true),
    z.union([z.record(z.string(), z.string()), z.string()]),
  ])
    expect(() => compile(value)).toThrow();
});
