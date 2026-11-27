import type { $ZodCheckDef, $ZodType, $ZodTypes } from "zod/v4/core";
import { type FieldManifest, fail } from "./model.js";
import { compare, identifier } from "./sql.js";

export function compile(
  schema: $ZodType,
  table: string,
  path: readonly string[],
  value = "$value",
  ancestors: ReadonlySet<$ZodType> = new Set(),
): FieldManifest {
  if (ancestors.has(schema)) fail(table, path, "cycle", "Recursive schemas are not supported");
  const next = new Set(ancestors).add(schema);
  const def = (schema as $ZodTypes)._zod.def;
  if (def.type === "object") {
    if (def.checks?.length || (def.catchall && def.catchall._zod.def.type !== "never"))
      fail(table, path, "object", "Expected named properties without catchalls or custom checks");
    const properties: string[] = [];
    const assertions: string[] = [];
    for (const key of Object.keys(def.shape).sort(compare)) {
      let quoted: string;
      try {
        quoted = identifier(key);
      } catch {
        return fail(table, [...path, key], "identifier", "Invalid nested property name");
      }
      const child = compile(
        def.shape[key] as $ZodType,
        table,
        [...path, key],
        `${value}[${JSON.stringify(key)}]`,
        next,
      );
      properties.push(`${quoted}: ${child.type}`);
      assertions.push(...child.assertions);
    }
    return { path, type: `{ ${properties.join(", ")} }`, assertions };
  }
  if (def.type === "array") {
    const item = "$this";
    const inner = compile(def.element, table, [...path, "*"], item, next);
    const assertions = inner.assertions.length
      ? [`array::len(${value}[WHERE NOT (${inner.assertions.join(" AND ")})]) = 0`]
      : [];
    for (const check of def.checks ?? []) {
      const rule = check._zod.def;
      if (
        rule.check === "min_length" &&
        "minimum" in rule &&
        Number.isSafeInteger(rule.minimum) &&
        Number(rule.minimum) >= 0
      )
        assertions.push(`array::len(${value}) >= ${rule.minimum}`);
      else if (
        rule.check === "max_length" &&
        "maximum" in rule &&
        Number.isSafeInteger(rule.maximum) &&
        Number(rule.maximum) >= 0
      )
        assertions.push(`array::len(${value}) <= ${rule.maximum}`);
      else if (
        rule.check === "length_equals" &&
        "length" in rule &&
        Number.isSafeInteger(rule.length) &&
        Number(rule.length) >= 0
      )
        assertions.push(`array::len(${value}) = ${rule.length}`);
      else fail(table, path, rule.check, "Unsupported array check");
    }
    return {
      path,
      type: `array<${inner.type}>`,
      assertions: [...new Set(assertions)].sort(compare),
    };
  }
  if (def.type === "literal" || def.type === "enum" || def.type === "null") {
    if (def.checks?.length) fail(table, path, def.type, "Custom literal checks are not supported");
    const values =
      def.type === "literal"
        ? def.values
        : def.type === "enum"
          ? Object.values(def.entries)
          : [null];
    const literals = values.map((value) => {
      if (
        value === null ||
        typeof value === "boolean" ||
        (typeof value === "string" && !/[\p{Cs}]/u.test(value)) ||
        (typeof value === "number" && Number.isFinite(value))
      )
        return JSON.stringify(value);
      return fail(
        table,
        path,
        def.type,
        "Expected a finite number, boolean, valid Unicode string, or null literal",
      );
    });
    if (!literals.length) fail(table, path, def.type, "Empty literal sets are not supported");
    return { path, type: [...new Set(literals)].sort(compare).join(" | "), assertions: [] };
  }
  if (def.type === "optional" || def.type === "nullable") {
    if (def.checks?.length) fail(table, path, def.type, "Custom wrapper checks are not supported");
    const inner = compile(def.innerType, table, path, value, next);
    const empty = def.type === "optional" ? "NONE" : "NULL";
    return {
      path,
      type: def.type === "optional" ? `option<${inner.type}>` : `${inner.type} | null`,
      assertions: inner.assertions.length
        ? [`(${value} = ${empty} OR (${inner.assertions.join(" AND ")}))`]
        : [],
    };
  }
  if (def.type === "number" && !def.coerce) {
    const checks = [...(def.checks?.map((check) => check._zod.def) ?? [])];
    if ("check" in def) checks.push(def as $ZodCheckDef);
    const integer = checks.some(
      (check) => check.check === "number_format" && "format" in check && check.format === "safeint",
    );
    const assertions = integer
      ? [`${value} >= -9007199254740991`, `${value} <= 9007199254740991`]
      : [`${value} >= -1.7976931348623157e308f`, `${value} <= 1.7976931348623157e308f`];
    for (const check of checks) {
      if (check.when) fail(table, path, check.check, "Conditional checks are not supported");
      if (check.check === "number_format" && "format" in check && check.format === "safeint")
        continue;
      if (
        (check.check === "greater_than" || check.check === "less_than") &&
        "value" in check &&
        typeof check.value === "number" &&
        Number.isFinite(check.value) &&
        "inclusive" in check &&
        typeof check.inclusive === "boolean"
      ) {
        const operator = check.check === "greater_than" ? ">" : "<";
        assertions.push(
          `${value} ${operator}${check.inclusive ? "=" : ""} ${JSON.stringify(check.value)}`,
        );
      } else {
        fail(table, path, check.check, "Unsupported numeric check");
      }
    }
    return {
      path,
      type: integer ? "int" : "float",
      assertions: [...new Set(assertions)].sort(compare),
    };
  }
  if (def.type === "string" && !def.coerce && !("format" in def)) {
    const assertions: string[] = [];
    const length = `string::len(${value})`;
    for (const check of def.checks ?? []) {
      const rule = check._zod.def;
      if (
        rule.check === "min_length" &&
        "minimum" in rule &&
        Number.isSafeInteger(rule.minimum) &&
        Number(rule.minimum) >= 0
      ) {
        assertions.push(`${length} >= ${rule.minimum}`);
      } else if (
        rule.check === "max_length" &&
        "maximum" in rule &&
        Number.isSafeInteger(rule.maximum) &&
        Number(rule.maximum) >= 0
      ) {
        assertions.push(`${length} <= ${rule.maximum}`);
      } else if (
        rule.check === "length_equals" &&
        "length" in rule &&
        Number.isSafeInteger(rule.length) &&
        Number(rule.length) >= 0
      ) {
        assertions.push(`${length} = ${rule.length}`);
      } else {
        fail(table, path, rule.check, "Unsupported string check");
      }
    }
    return { path, type: "string", assertions: [...new Set(assertions)].sort(compare) };
  }
  if (def.checks?.length) fail(table, path, def.type, "Checks are not supported yet");
  if (def.type === "boolean" && !def.coerce) {
    return { path, type: "bool", assertions: [] };
  }
  return fail(table, path, def.type, "Unsupported Zod construct");
}
