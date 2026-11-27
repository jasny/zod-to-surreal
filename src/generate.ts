import type { $ZodType } from "zod/v4/core";
import { compile } from "./compile.js";
import {
  type FieldManifest,
  fail,
  type GenerationResult,
  type TableDefinition,
  type TableManifest,
} from "./model.js";
import { compare, identifier } from "./sql.js";

export function defineTable<const T extends TableDefinition>(definition: T): T {
  return definition;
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
      const {
        matches: _matches,
        dictionaryValue,
        ...field
      } = compile(def.shape[key] as $ZodType, table.name, [key]);
      fields.push(field);
      statements.push(
        `DEFINE FIELD ${field.path.map(identifier).join(".")} ON TABLE ${tableName} TYPE ${field.type}${field.assertions.length ? ` ASSERT ${field.assertions.join(" AND ")}` : ""};`,
      );
      if (dictionaryValue) {
        fields.push(dictionaryValue);
        statements.push(
          `DEFINE FIELD ${field.path.map(identifier).join(".")}.* ON TABLE ${tableName} TYPE ${dictionaryValue.type};`,
        );
      }
    }
    tables.push({ name: table.name, fields });
  }
  return {
    surql: statements.length ? `${statements.join("\n")}\n` : "",
    manifest: { surrealdbMajor: 4, tables },
    diagnostics: [],
  };
}
