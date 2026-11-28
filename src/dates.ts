import { z } from "zod";
import type { $ZodType, $ZodTypes } from "zod/v4/core";
import { type FieldManifest, fail } from "./model.js";
import { compare } from "./sql.js";

export const MIN_DATE = "0000-01-01T00:00:00.000Z";
export const MAX_DATE = "9999-12-31T23:59:59.999Z";

export function surrealDate(): z.ZodDate {
  return z.date().min(new Date(MIN_DATE)).max(new Date(MAX_DATE));
}

export function dateInfo(
  schema: $ZodType,
): { kind: "date" | "iso"; precision: number } | undefined {
  const def = (schema as $ZodTypes)._zod.def;
  if (def.type === "date") return { kind: "date", precision: 3 };
  if (def.type !== "string") return undefined;
  const rules = (def.checks ?? []).map((check) => check._zod.def);
  const rule =
    "format" in def ? def : rules.find((entry) => "format" in entry && entry.format === "datetime");
  if (rule && "format" in rule && rule.format === "datetime")
    return { kind: "iso", precision: "precision" in rule ? Number(rule.precision) : -1 };
  return undefined;
}

export function compileDate(
  schema: $ZodType,
  table: string,
  path: readonly string[],
  value: string,
): (FieldManifest & { matches: string }) | undefined {
  const info = dateInfo(schema);
  if (!info) return undefined;
  const def = (schema as $ZodTypes)._zod.def;
  if ("coerce" in def && def.coerce)
    fail(table, path, "datetime", "Date coercion is not supported");
  const assertions: string[] = [];
  if (info.kind === "date") {
    let minimum = -Infinity;
    let maximum = Infinity;
    for (const check of def.checks ?? []) {
      const rule = check._zod.def;
      if (
        (rule.check !== "greater_than" && rule.check !== "less_than") ||
        !("value" in rule) ||
        !(rule.value instanceof Date) ||
        !Number.isFinite(rule.value.valueOf()) ||
        ("when" in rule && rule.when)
      )
        fail(table, path, "date", "Unsupported date check");
      const inclusive = "inclusive" in rule && rule.inclusive === true;
      const bound = rule.value.valueOf();
      if (rule.check === "greater_than") minimum = Math.max(minimum, bound + (inclusive ? 0 : 1));
      else maximum = Math.min(maximum, bound - (inclusive ? 0 : 1));
    }
    if (minimum < Date.parse(MIN_DATE) || maximum > Date.parse(MAX_DATE) || minimum > maximum)
      fail(
        table,
        path,
        "date",
        "Bound Date schemas to UTC years 0000 through 9999, or use surrealDate()",
      );
    assertions.push(
      `${value} >= d${JSON.stringify(new Date(minimum).toISOString())}`,
      `${value} <= d${JSON.stringify(new Date(maximum).toISOString())}`,
    );
  } else {
    const rules = (def.checks ?? []).map((check) => check._zod.def);
    const rule = "format" in def ? def : rules[0];
    if (
      !rule ||
      rules.length > ("format" in def ? 0 : 1) ||
      !("offset" in rule) ||
      rule.offset ||
      !("local" in rule) ||
      rule.local ||
      !("precision" in rule) ||
      rule.precision === null ||
      !Number.isInteger(info.precision) ||
      info.precision < 0 ||
      info.precision > 9 ||
      ("when" in rule && rule.when)
    )
      fail(
        table,
        path,
        "datetime",
        "Use a UTC ISO datetime with explicit precision from 0 through 9 and no additional checks",
      );
    assertions.push(`time::year(${value}) >= 0`, `time::year(${value}) <= 9999`);
  }
  if (info.precision < 9)
    assertions.push(
      `string::ends_with(time::format(${value}, "%f"), ${JSON.stringify("0".repeat(9 - info.precision))})`,
    );
  const sorted = [...new Set(assertions)].sort(compare);
  return {
    path,
    type: "datetime",
    assertions: sorted,
    matches: `(IF type::is_datetime(${value}) THEN (${sorted.join(" AND ")}) ELSE false END)`,
  };
}
