import type { $ZodType } from "zod/v4/core";
import { compile } from "./compile.js";
import { compileIndexes } from "./indexes.js";
import { migrate } from "./migrate.js";
import {
  type FieldManifest,
  fail,
  type GenerationOptions,
  type GenerationResult,
  type TableDefinition,
  type TableManifest,
} from "./model.js";
import { renderField, renderIndex } from "./render.js";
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

export function generateSurrealSchema(
  definitions: readonly TableDefinition[],
  options: GenerationOptions = {},
): GenerationResult {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    Object.keys(options).some((key) => key !== "current")
  )
    fail(
      "<options>",
      [],
      "options",
      "Expected an options object with an optional current snapshot",
    );
  const tables: TableManifest[] = [];
  const groups = new Map<string, string[]>();
  const names = new Set<string>();
  const defaults = new Map<object, unknown>();
  if (!Array.isArray(definitions))
    fail("<metadata>", [], "table", "Expected an array of table definitions");

  for (const table of definitions) {
    if (
      !table ||
      typeof table.name !== "string" ||
      !table.schema?._zod?.def ||
      typeof table.schema._zod.def.type !== "string" ||
      Object.keys(table).some((key) => !["name", "schema", "indexes"].includes(key))
    )
      fail("<metadata>", [], "table", "Expected name, Zod object schema, and optional indexes");
  }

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
    const statements: string[] = [];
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
        references,
        ...field
      } = compile(def.shape[key] as $ZodType, table.name, [key], "$value", new Set(), defaults);
      fields.push({ ...field, ...(references.length ? { references } : {}) });
      statements.push(renderField(table.name, field));
      if (dictionaryValue) {
        fields.push(dictionaryValue);
        statements.push(renderField(table.name, dictionaryValue));
      }
    }
    const indexes = compileIndexes(table);
    for (const index of indexes) {
      statements.push(renderIndex(table.name, index));
    }
    tables.push({
      name: table.name,
      fields,
      indexes,
      references: [
        ...new Set(
          fields.flatMap((field) => field.references ?? []).map((reference) => reference.table),
        ),
      ].sort(compare),
    });
    groups.set(table.name, statements);
  }
  const ordered: TableManifest[] = [];
  const visited = new Set<string>();
  const active = new Set<string>();
  const byName = new Map(tables.map((table) => [table.name, table]));
  function visit(table: TableManifest): void {
    if (active.has(table.name)) fail(table.name, [], "record", "Cyclic table references");
    if (visited.has(table.name)) return;
    active.add(table.name);
    for (const reference of table.references) {
      const target = byName.get(reference);
      if (!target)
        fail(
          table.name,
          table.fields
            .flatMap((field) => field.references ?? [])
            .find((entry) => entry.table === reference)?.path ?? [],
          "record",
          `Missing referenced table: ${reference}`,
        );
      visit(target);
    }
    active.delete(table.name);
    visited.add(table.name);
    ordered.push(table);
  }
  for (const table of tables) visit(table);
  const statements = ordered.flatMap((table) => groups.get(table.name) ?? []);
  const plan = Object.hasOwn(options, "current")
    ? migrate(ordered, groups, options.current)
    : { surql: statements.length ? `${statements.join("\n")}\n` : "", diagnostics: [] };
  return {
    surql: plan.surql,
    manifest: { surrealdbMajor: 4, tables: ordered },
    diagnostics: plan.diagnostics,
  };
}
