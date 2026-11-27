import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test("numbers preserve finite JavaScript doubles and reject nonfinite values", async () => {
  await parity(
    z.number(),
    [
      0,
      -1,
      1.5,
      Number.MAX_VALUE,
      -Number.MAX_VALUE,
      Number.MIN_VALUE,
      Number.MAX_SAFE_INTEGER + 1,
    ],
    [NaN, Infinity, -Infinity, "1", true, null, undefined],
  );
});

test("number coercion and unsupported formats fail", () => {
  for (const schema of [z.coerce.number(), z.float32(), z.number().multipleOf(2)]) {
    expect(() =>
      generateSurrealSchema([{ name: "sample", schema: z.object({ value: schema }) }]),
    ).toThrow();
  }
});

test("integers stay integers and enforce JavaScript safe integer bounds", async () => {
  for (const schema of [z.int(), z.number().int()]) {
    await parity(
      schema,
      [0, -1, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER],
      [0.5, Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1, NaN, Infinity],
    );
    expect(
      generateSurrealSchema([{ name: "sample", schema: z.object({ value: schema }) }]).manifest
        .tables[0]?.fields[0]?.type,
    ).toBe("int");
  }
});
