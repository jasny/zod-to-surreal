import type { FieldManifest, IndexManifest } from "./model.js";
import { identifier, literal } from "./sql.js";

export function fieldPath(field: FieldManifest): string {
  return field.path
    .map((part, index) => (index > 0 && part === "*" ? "*" : identifier(part)))
    .join(".");
}

export function renderField(table: string, field: FieldManifest, overwrite = false): string {
  return `DEFINE FIELD ${overwrite ? "OVERWRITE " : ""}${fieldPath(field)} ON TABLE ${identifier(table)} TYPE ${field.type}${Object.hasOwn(field, "default") ? ` DEFAULT ${literal(field.default)}` : ""}${field.assertions.length ? ` ASSERT ${field.assertions.join(" AND ")}` : ""};`;
}

export function renderIndex(table: string, index: IndexManifest): string {
  return `DEFINE INDEX ${identifier(index.name)} ON TABLE ${identifier(table)} FIELDS ${index.fields.map((path) => path.map(identifier).join(".")).join(", ")}${index.unique ? " UNIQUE" : ""};`;
}
