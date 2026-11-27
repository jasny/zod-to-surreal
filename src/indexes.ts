import type { $ZodType, $ZodTypes } from "zod/v4/core";
import { fail, type IndexManifest, type TableDefinition } from "./model.js";
import { compare, identifier } from "./sql.js";

export function compileIndexes(table: TableDefinition): IndexManifest[] {
  if (table.indexes !== undefined && !Array.isArray(table.indexes))
    fail(table.name, [], "index", "Expected an array of indexes");
  const names = new Set<string>();
  const indexes: IndexManifest[] = [];
  for (const index of table.indexes ?? []) {
    if (
      !index ||
      typeof index.name !== "string" ||
      !Array.isArray(index.fields) ||
      !index.fields.length ||
      (index.unique !== undefined && typeof index.unique !== "boolean") ||
      Object.keys(index).some((key) => !["name", "fields", "unique"].includes(key))
    )
      fail(table.name, [], "index", "Invalid index metadata");
    try {
      identifier(index.name);
    } catch {
      fail(table.name, [], "index", "Invalid index name");
    }
    if (names.has(index.name)) fail(table.name, [], "index", "Duplicate index name");
    names.add(index.name);
    const paths = new Set<string>();
    const fields = index.fields.map((field: string | readonly string[]) => {
      if (typeof field !== "string" && !Array.isArray(field))
        fail(table.name, [], "index", "Expected a field name or path");
      const path = typeof field === "string" ? [field] : [...field];
      if (!path.length || path.some((part) => typeof part !== "string"))
        fail(table.name, [], "index", "Expected a nonempty field path");
      let schema: $ZodType = table.schema;
      for (const part of path) {
        let def = (schema as $ZodTypes)._zod.def;
        while (def.type === "optional" || def.type === "nullable" || def.type === "default") {
          schema = def.innerType;
          def = (schema as $ZodTypes)._zod.def;
        }
        if (def.type !== "object" || !Object.hasOwn(def.shape, part))
          fail(
            table.name,
            path,
            "index",
            "Index field does not exist or crosses an unsupported container",
          );
        schema = def.shape[part] as $ZodType;
      }
      const key = JSON.stringify(path);
      if (paths.has(key)) fail(table.name, path, "index", "Duplicate field in index");
      paths.add(key);
      return path;
    });
    indexes.push({ name: index.name, fields, unique: index.unique ?? false });
  }
  return indexes.sort((a, b) => compare(a.name, b.name));
}
