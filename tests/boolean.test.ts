import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test("boolean fields preserve booleans and reject other types and absence", async () => {
  await parity(z.boolean(), [true, false], ["true", 1, null, undefined, [], {}]);
});

test("boolean coercion and custom checks are rejected", () => {
  for (const schema of [z.coerce.boolean(), z.boolean().refine(() => true)]) {
    expect(() =>
      generateSurrealSchema([{ name: "sample", schema: z.object({ value: schema }) }]),
    ).toThrow();
  }
});
