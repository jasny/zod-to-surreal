import { expect, test } from "vitest";
import { z } from "zod";
import { generateSurrealSchema, SchemaGenerationError } from "../src/index.js";
import { parity } from "./database.js";

test.each([
  { schema: z.array(z.string().optional()), valid: [[undefined, "a"]], invalid: [[null]] },
  { schema: z.array(z.string()), valid: [[], ["a", "b"]], invalid: ["a", [1], [null]] },
  {
    schema: z.array(z.number().min(2)).min(1).max(2),
    valid: [[2], [2, 3]],
    invalid: [[], [1], [2, 3, 4]],
  },
  {
    schema: z.array(z.boolean()).length(2),
    valid: [[true, false]],
    invalid: [[], [true], [true, false, true]],
  },
  {
    schema: z.array(z.array(z.string().min(2))),
    valid: [[], [["ab"], ["cd"]]],
    invalid: [[["a"]], [["ab"], [1]]],
  },
  {
    schema: z.array(z.string().nullable()).optional(),
    valid: [undefined, [null, "a"]],
    invalid: [null, [1]],
  },
])("typed arrays enforce element rules and length: $schema", async ({ schema, valid, invalid }) => {
  await parity(schema, valid, invalid);
});

test("array element errors retain the wildcard field path", () => {
  try {
    generateSurrealSchema([{ name: "sample", schema: z.object({ tags: z.array(z.bigint()) }) }]);
    expect.fail("Expected an unsupported type error");
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaGenerationError);
    expect((error as SchemaGenerationError).diagnostics[0]?.path).toEqual(["tags", "*"]);
  }
  expect(() =>
    generateSurrealSchema([
      { name: "sample", schema: z.object({ tags: z.array(z.string()).refine(() => true) }) },
    ]),
  ).toThrow("Unsupported array check");
});

test("invalid array bounds fail during generation", () => {
  expect(() =>
    generateSurrealSchema([
      { name: "sample", schema: z.object({ value: z.array(z.string()).min(Infinity) }) },
    ]),
  ).toThrow("Unsupported array check");
});
