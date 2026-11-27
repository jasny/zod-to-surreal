import { RecordId } from "surrealdb";
import { z } from "zod";
import type { $ZodType } from "zod/v4/core";
import { identifier } from "./sql.js";

const links = new WeakMap<object, string>();

export function recordLink<const T extends string>(table: T): z.ZodType<RecordId<T>> {
  identifier(table);
  const schema = z.custom<RecordId<T>>(
    (value) =>
      value instanceof RecordId &&
      value.table.name === table &&
      ((typeof value.id === "string" && value.id.length > 0 && !/[\p{Cs}]/u.test(value.id)) ||
        (typeof value.id === "number" && Number.isSafeInteger(value.id))),
    { message: `Expected an SDK RecordId for table ${table} with a string or safe integer id` },
  );
  links.set(schema._zod.def, table);
  return schema;
}

export function linkedTable(schema: $ZodType): string | undefined {
  return links.get(schema._zod.def);
}
