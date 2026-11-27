import { DateTime, RecordId } from "surrealdb";
import {
  type $ZodType,
  type $ZodTypes,
  type input,
  type output,
  parse,
  safeParse,
} from "zod/v4/core";
import { compileDate, dateInfo } from "./dates.js";
import { linkedTable } from "./links.js";
import type { TableDefinition } from "./model.js";

function convert(schema: $ZodType, value: unknown, direction: "write" | "read"): unknown {
  if (value === undefined || value === null) return value;
  const def = (schema as $ZodTypes)._zod.def;
  if (def.type === "optional" || def.type === "nullable" || def.type === "default")
    return convert(def.innerType, value, direction);
  if (def.type === "union") {
    for (const option of def.options) {
      if (direction === "write") {
        const result = safeParse(option, value);
        if (result.success) return convert(option, result.data, direction);
        continue;
      }
      try {
        const candidate = convert(option, value, direction);
        const result = safeParse(option, candidate);
        if (result.success) return result.data;
      } catch {
        // Try the next branch when this branch cannot represent the wire value.
      }
    }
    throw new TypeError("No union branch matches the wire value");
  }
  const date = dateInfo(schema);
  if (date) {
    compileDate(schema, "<wire>", [], "$value");
    if (direction === "write") {
      if (value instanceof Date || typeof value === "string")
        return value instanceof Date ? new DateTime(value) : new DateTime(value);
      throw new TypeError("Expected a Date or ISO datetime string");
    }
    if (!(value instanceof DateTime)) throw new TypeError("Expected an SDK DateTime");
    if (date.kind === "date") {
      if (value.toCompact()[1] % 1_000_000n !== 0n)
        throw new TypeError("DateTime exceeds JavaScript Date precision");
      return value.toDate();
    }
    const match = /^(.*:\d{2})(?:\.(\d+))?Z$/.exec(value.toISOString());
    if (!match) throw new TypeError("Expected a UTC DateTime");
    const fraction = (match[2] ?? "").padEnd(9, "0");
    if (/[^0]/.test(fraction.slice(date.precision)))
      throw new TypeError("DateTime exceeds the declared ISO precision");
    return `${match[1]}${date.precision ? `.${fraction.slice(0, date.precision)}` : ""}Z`;
  }
  if (linkedTable(schema) !== undefined) {
    if (!(value instanceof RecordId)) throw new TypeError("Expected an SDK RecordId");
    return value;
  }
  if (def.type === "array" && Array.isArray(value))
    return value.map((entry) => convert(def.element, entry, direction));
  if (
    (def.type === "object" || def.type === "record") &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => {
          if (/[\p{Cs}]/u.test(key)) throw new TypeError("Unpaired surrogate in object key");
          const child = def.type === "object" ? def.shape[key] : def.valueType;
          return [key, child ? convert(child, entry, direction) : entry];
        }),
    );
  }
  if (typeof value === "string" && /[\p{Cs}]/u.test(value))
    throw new TypeError("Unpaired surrogate in wire string");
  return value;
}

export function toSurrealRecord<T extends TableDefinition>(
  table: T,
  inputValue: input<T["schema"]>,
): Record<string, unknown> {
  return convert(table.schema, parse(table.schema, inputValue), "write") as Record<string, unknown>;
}

export function fromSurrealRecord<T extends TableDefinition>(
  table: T,
  record: unknown,
): output<T["schema"]> {
  if (record === null || typeof record !== "object" || Array.isArray(record))
    throw new TypeError("Expected a database record");
  const fields = Object.fromEntries(Object.entries(record).filter(([key]) => key !== "id"));
  return parse(table.schema, convert(table.schema, fields, "read")) as output<T["schema"]>;
}
