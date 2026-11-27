import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test.each([
  {
    schema: z.string().regex(/^[a-z][a-z0-9_-]{1,5}$/),
    valid: ["ab", "a_1"],
    invalid: ["A1", "a", "a!", "ab\n", "😀"],
  },
  {
    schema: z.string().regex(/^\d{2}-\w+$/),
    valid: ["12-ab_"],
    invalid: ["١٢-ab", "12-é", "12-😀"],
  },
  { schema: z.string().regex(/^(a|b)+(?:c)?$/), valid: ["ab", "abc"], invalid: ["d", "abc\n"] },
  {
    schema: z.string().regex(/^.{2}$/u),
    valid: ["😀😀", "ab"],
    invalid: ["a", "a\n", "a\r", "a\u2028", "a\u2029"],
  },
  { schema: z.string().regex(/^[^a]+$/u), valid: ["😀", "b"], invalid: ["a", "ab"] },
  { schema: z.string().regex(/x\/y/), valid: ["x/y"], invalid: ["xy"] },
  { schema: z.string().regex(/^[[]+$/), valid: ["[", "[["], invalid: ["]", "a"] },
  { schema: z.string().regex(/^\[a\]$/), valid: ["[a]"], invalid: ["a"] },
  { schema: z.string().regex(/^a]$/), valid: ["a]"], invalid: ["a"] },
])("common regex subset has matching semantics: $schema", async ({ schema, valid, invalid }) => {
  await parity(schema, valid, invalid);
});

test("unsupported regex constructs fail without dropping validation", () => {
  for (const pattern of [
    /a/i,
    /a/m,
    /a/g,
    /a/y,
    /./,
    /[^a]/,
    /(?=a)a/,
    /(a)\1/,
    /\s/,
    /\p{L}/u,
    /é/,
    // biome-ignore lint/correctness/noEmptyCharacterClassInRegex: Exercise rejected caller input.
    /[]/,
    // biome-ignore lint/correctness/noEmptyCharacterClassInRegex: Exercise rejected caller input.
    /[^]/u,
    /[a&&b]/,
    /[a~~b]/,
    /a{1001}/,
    /(a{1000}){1000}/,
    /a{bad}/,
  ]) {
    expect(() =>
      generateSurrealSchema([
        { name: "sample", schema: z.object({ value: z.string().regex(pattern) }) },
      ]),
    ).toThrow("Unsupported regex");
  }
});
