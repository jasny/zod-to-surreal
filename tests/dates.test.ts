import { DateTime, RecordId } from "surrealdb";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  defineTable,
  fromSurrealRecord,
  generateSurrealSchema,
  surrealDate,
  toSurrealRecord,
} from "../src/index.js";
import { withDatabase } from "./database.js";

test("bounded dates use native datetimes and round-trip at millisecond precision", async () => {
  const table = defineTable({ name: "sample", schema: z.strictObject({ value: surrealDate() }) });
  await withDatabase(generateSurrealSchema([table]).surql, async (db) => {
    for (const value of [
      new Date("0000-01-01T00:00:00.000Z"),
      new Date("2024-02-29T12:34:56.789Z"),
      new Date("9999-12-31T23:59:59.999Z"),
    ]) {
      const id = new RecordId("sample", String(value.valueOf()));
      const wire = toSurrealRecord(table, { value });
      expect(wire.value).toBeInstanceOf(DateTime);
      await db.create(id).content(wire);
      expect(fromSurrealRecord(table, await db.select(id))).toEqual({ value });
    }
    await expect(
      db
        .create(new RecordId("sample", "nano"))
        .content({ value: new DateTime("2024-01-01T00:00:00.000000001Z") }),
    ).rejects.toThrow();
    expect(() => toSurrealRecord(table, { value: new Date("+010000-01-01T00:00:00Z") })).toThrow();
  });
});

test.each([0, 1, 3, 6, 9])(
  "ISO datetime precision %i maps losslessly to the SDK and back",
  async (precision) => {
    const table = defineTable({
      name: "sample",
      schema: z.object({ value: z.iso.datetime({ precision }) }),
    });
    const value = `2024-02-29T12:34:56${precision ? `.${"123456789".slice(0, precision)}` : ""}Z`;
    await withDatabase(generateSurrealSchema([table]).surql, async (db) => {
      const id = new RecordId("sample", "one");
      await db.create(id).content(toSurrealRecord(table, { value }));
      expect(fromSurrealRecord(table, await db.select(id))).toEqual({ value });
      if (precision < 9)
        await expect(
          db
            .create(new RecordId("sample", "bad"))
            .content({ value: new DateTime("2024-02-29T12:34:56.123456789Z") }),
        ).rejects.toThrow();
    });
  },
);

test("date restrictions reject ambiguous or lossy schemas and extra checks", () => {
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }]);
  for (const value of [
    z.date(),
    z.coerce.date(),
    z.date().min(new Date("2020-01-01")),
    surrealDate().refine(() => true),
    z.iso.datetime(),
    z.iso.datetime({ precision: 10 }),
    z.iso.datetime({ precision: 3, offset: true }),
    z.iso.datetime({ precision: 3, local: true }),
    z.iso.datetime({ precision: 3 }).min(1),
  ])
    expect(() => compile(value)).toThrow();
  expect(compile(z.string().datetime({ precision: 3 })).surql).toContain("TYPE datetime");
});

test("redundant date bounds normalize to the effective supported range", async () => {
  const compile = (value: z.ZodType) =>
    generateSurrealSchema([{ name: "sample", schema: z.object({ value }) }]);
  const redundant = surrealDate()
    .min(new Date(-8_640_000_000_000_000))
    .max(new Date(8_640_000_000_000_000));
  const result = compile(redundant);
  expect(result).toEqual(compile(surrealDate()));
  await withDatabase(result.surql, async (db) => {
    await db
      .create(new RecordId("sample", "one"))
      .content({ value: new DateTime("2024-01-01T00:00:00Z") });
  });
  expect(() =>
    compile(surrealDate().min(new Date("2030-01-01")).max(new Date("2020-01-01"))),
  ).toThrow();
});

test("wire conversion handles nested optional objects, dates, strings and unions", () => {
  const table = defineTable({
    name: "sample",
    schema: z.object({
      nested: z.object({ when: surrealDate().nullable(), optional: z.string().optional() }),
      alternatives: z.array(z.union([surrealDate(), z.string()])),
      iso: z.union([z.iso.datetime({ precision: 3 }), z.literal(false)]),
    }),
  });
  generateSurrealSchema([table]);
  const value = {
    nested: { when: null, optional: undefined },
    alternatives: [new Date("2024-01-01T00:00:00Z"), "literal"],
    iso: "2024-01-01T00:00:00.000Z",
  };
  const wire = toSurrealRecord(table, value);
  expect(wire.nested).toEqual({ when: null });
  expect(fromSurrealRecord(table, { id: new RecordId("sample", "one"), ...wire })).toEqual({
    ...value,
    nested: { when: null },
  });
  expect(() => toSurrealRecord(table, { ...value, alternatives: ["\ud800"] })).toThrow(
    "Unpaired surrogate",
  );
  expect(() => fromSurrealRecord(table, null)).toThrow("Expected a database record");
  expect(() => fromSurrealRecord(table, { ...wire, iso: 42 })).toThrow();
  expect(() =>
    fromSurrealRecord(
      { name: "sample", schema: z.object({ value: surrealDate() }) },
      { value: new DateTime("2024-01-01T00:00:00.000000001Z") },
    ),
  ).toThrow("precision");
});
