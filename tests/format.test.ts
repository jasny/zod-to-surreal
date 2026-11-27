import { test } from "vitest";
import { z } from "zod";
import { parity } from "./database.js";

test.each([z.email(), z.string().email()])(
  "email format matches the Zod pattern: %s",
  async (schema) => {
    await parity(
      schema,
      ["a@example.com", "a.b+tag@example.co.uk", "A@EXAMPLE.COM"],
      [
        "a@localhost",
        ".a@example.com",
        "a..b@example.com",
        "a@-example.com",
        "a@example.com\n",
        "é@example.com",
        "not-email",
      ],
    );
  },
);

test.each([z.uuid(), z.string().uuid()])(
  "UUID format retains string representation: %s",
  async (schema) => {
    await parity(
      schema,
      [
        "550e8400-e29b-41d4-a716-446655440000",
        "550E8400-E29B-41D4-A716-446655440000",
        "00000000-0000-0000-0000-000000000000",
        "ffffffff-ffff-ffff-ffff-ffffffffffff",
      ],
      [
        "550e8400-e29b-01d4-a716-446655440000",
        "550e8400-e29b-41d4-1716-446655440000",
        "550e8400-e29b-41d4-a716-446655440000\n",
        "invalid",
      ],
    );
  },
);

test("UUID version-specific patterns are enforced", async () => {
  await parity(
    z.uuid({ version: "v4" }),
    ["550e8400-e29b-41d4-a716-446655440000"],
    ["550e8400-e29b-11d4-a716-446655440000", "00000000-0000-0000-0000-000000000000"],
  );
});
