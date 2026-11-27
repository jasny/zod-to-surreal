import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test("optional fields allow NONE but reject NULL", async () => {
  await parity(z.string().min(2).optional(), [undefined, "ab"], [null, "a", 1]);
});

test("nullable fields allow NULL but require presence", async () => {
  await parity(z.number().min(2).nullable(), [null, 2, 3], [undefined, 1, "2"]);
});

test.each([z.string().min(2).nullish(), z.string().min(2).optional().nullable()])(
  "nullish wrappers preserve both NONE and NULL: %s",
  async (schema) => {
    await parity(schema, [undefined, null, "ab"], ["a", 1]);
  },
);

test("custom checks on wrappers fail instead of disappearing", () => {
  const value = z
    .string()
    .optional()
    .refine(() => true);
  expect(() => generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }])).toThrow(
    "Custom wrapper checks",
  );
});
