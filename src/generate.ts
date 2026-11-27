import type { $ZodCheckDef, $ZodType, $ZodTypes } from "zod/v4/core";
import {
  type FieldManifest,
  type GenerationResult,
  SchemaGenerationError,
  type TableDefinition,
  type TableManifest,
} from "./model.js";
import { compare, identifier } from "./sql.js";

export function defineTable<const T extends TableDefinition>(definition: T): T {
  return definition;
}

export function fail(
  table: string,
  path: readonly string[],
  construct: string,
  reason: string,
): never {
  throw new SchemaGenerationError([
    { severity: "error", table, path: [...path], construct, reason },
  ]);
}

function name(value: string, table: string, path: readonly string[]): string {
  try {
    return identifier(value);
  } catch {
    return fail(
      table,
      path,
      "identifier",
      "Expected a nonempty identifier without control characters or unpaired surrogates",
    );
  }
}

function compile(schema: $ZodType, table: string, path: readonly string[]): FieldManifest {
  const def = (schema as $ZodTypes)._zod.def;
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
    const inner = compile(def.innerType, table, path);
    const empty = def.type === "optional" ? "NONE" : "NULL";
    return {
      path,
      type: def.type === "optional" ? `option<${inner.type}>` : `${inner.type} | null`,
      assertions: inner.assertions.length
        ? [`($value = ${empty} OR (${inner.assertions.join(" AND ")}))`]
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
      ? ["$value >= -9007199254740991", "$value <= 9007199254740991"]
      : ["$value >= -1.7976931348623157e308f", "$value <= 1.7976931348623157e308f"];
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
          `$value ${operator}${check.inclusive ? "=" : ""} ${JSON.stringify(check.value)}`,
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
    const length = "string::len($value)";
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

export function generateSurrealSchema(definitions: readonly TableDefinition[]): GenerationResult {
  const tables: TableManifest[] = [];
  const statements: string[] = [];
  const names = new Set<string>();

  for (const table of [...definitions].sort((a, b) => compare(a.name, b.name))) {
    const tableName = name(table.name, table.name, []);
    if (names.has(table.name)) fail(table.name, [], "table", "Duplicate table name");
    names.add(table.name);
    const def = table.schema._zod.def;
    if (
      def.type !== "object" ||
      def.checks?.length ||
      (def.catchall && def.catchall._zod.def.type !== "never")
    ) {
      fail(
        table.name,
        [],
        def.type,
        "Expected an object with named fields and no catchall or custom checks",
      );
    }
    const fields: FieldManifest[] = [];
    statements.push(`DEFINE TABLE ${tableName} SCHEMAFULL;`);
    for (const key of Object.keys(def.shape).sort(compare)) {
      name(key, table.name, [key]);
      if (key === "id")
        fail(
          table.name,
          [key],
          "id",
          "SurrealDB owns the record id; omit it from the table schema",
        );
      const field = compile(def.shape[key] as $ZodType, table.name, [key]);
      fields.push(field);
      statements.push(
        `DEFINE FIELD ${field.path.map(identifier).join(".")} ON TABLE ${tableName} TYPE ${field.type}${field.assertions.length ? ` ASSERT ${field.assertions.join(" AND ")}` : ""};`,
      );
    }
    tables.push({ name: table.name, fields });
  }
  return {
    surql: statements.length ? `${statements.join("\n")}\n` : "",
    manifest: { surrealdbMajor: 4, tables },
    diagnostics: [],
  };
}
