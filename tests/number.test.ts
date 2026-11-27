import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema } from "../src/index.js";
import { parity } from "./database.js";

test("numbers preserve finite JavaScript doubles and reject nonfinite values", async () => {
  await parity(
    z.number(),
    [
      0,
      -0,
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

test.each([
  { schema: z.number().min(-2).max(2), valid: [-2, 0, 2], invalid: [-2.1, 2.1] },
  { schema: z.number().gt(-2).lt(2), valid: [-1.9, 0, 1.9], invalid: [-2, 2] },
  { schema: z.number().positive(), valid: [Number.MIN_VALUE, 1], invalid: [0, -1] },
  { schema: z.number().nonnegative(), valid: [0, 1], invalid: [-1] },
  { schema: z.number().negative(), valid: [-1], invalid: [0, 1] },
  { schema: z.int().min(0).max(10), valid: [0, 10], invalid: [-1, 11, 0.5] },
  { schema: z.number().min(1e20).max(1e21), valid: [1e20, 1e21], invalid: [1e19, 1e22] },
])("numeric bounds match Zod: $schema", async ({ schema, valid, invalid }) => {
  await parity(schema, valid, invalid);
});

test("equivalent numeric checks produce identical bytes", () => {
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "n", schema: z.object({ value }) }]);
  expect(compile(z.number().min(0).max(3))).toEqual(compile(z.number().max(3).min(0).min(0)));
  expect(() => compile(z.number().min(Infinity))).toThrow("Unsupported numeric check");
});
