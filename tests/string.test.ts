import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test.each([
  {
    schema: z.string().min(2).max(3),
    valid: ["ab", "abc", "😀a", "😀😀", "e\u0301"],
    invalid: ["", "a", "😀", "abcd", "😀😀😀😀"],
  },
  {
    schema: z.string().length(2),
    valid: ["ab", "😀a", "😀😀", "e\u0301"],
    invalid: ["", "a", "😀", "😀😀😀"],
  },
  { schema: z.string().max(0), valid: [""], invalid: ["a", "😀"] },
  { schema: z.string().min(4), valid: ["😀😀😀😀", "abcd"], invalid: ["😀😀", "abc"] },
])(
  "string lengths count Unicode code points like Zod: $schema",
  async ({ schema, valid, invalid }) => {
    await parity(schema, valid, invalid);
  },
);

test("string rules are deterministic and unsupported mutations fail", () => {
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "s", schema: z.object({ value }) }]);
  expect(compile(z.string().min(1).max(3))).toEqual(compile(z.string().max(3).min(1)));
  for (const schema of [
    z.string().trim(),
    z.string().toLowerCase(),
    z.string().refine(() => true),
    z.string().min(Infinity),
  ]) {
    expect(() => compile(schema)).toThrow("Unsupported string check");
  }
});
