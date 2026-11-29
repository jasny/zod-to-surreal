import { type Diagnostic, type FieldManifest, fail, type TableManifest } from "./model.js";
import { normalizeExpression } from "./normalize/expression.js";
import { acceptsNone, normalizeKind, normalizePath, unionNodes } from "./normalize/kind.js";
import type { Node } from "./normalize/tokens.js";
import { fieldPath, renderField, renderIndex } from "./render.js";
import {
  type CurrentField,
  readSnapshot,
  requireGeneratedField,
  requireGeneratedIndex,
  requireGeneratedTable,
} from "./snapshot.js";
import { compare, identifier, literal } from "./sql.js";
import { safeWidening } from "./widen.js";

function checked<T>(table: string, path: readonly string[], normalize: () => T): T {
  try {
    return normalize();
  } catch (error) {
    return fail(
      table,
      path,
      "snapshot",
      `Unsupported schema snapshot: ${error instanceof Error ? error.message : "invalid definition"}`,
    );
  }
}

function equivalentField(table: string, desired: FieldManifest, current: CurrentField): boolean {
  return checked(table, desired.path, () => {
    if (normalizeKind(desired.type) !== normalizeKind(current.kind)) return false;
    const wantAssertion = desired.assertions.length
      ? normalizeExpression(desired.assertions.join(" AND "))
      : undefined;
    const oldAssertion =
      current.assert === undefined ? undefined : normalizeExpression(current.assert);
    if (wantAssertion !== oldAssertion) return false;
    const wantDefault = Object.hasOwn(desired, "default")
      ? normalizeExpression(literal(desired.default))
      : undefined;
    const oldDefault =
      current.default === undefined ? undefined : normalizeExpression(current.default);
    return wantDefault === oldDefault;
  });
}

function descendant(kind: Node, path: readonly (string | null)[]): Node | undefined {
  if (!path.length) return kind;
  if (!Array.isArray(kind)) return undefined;
  if (kind[0] === "union") {
    const branches = kind
      .slice(1)
      .map((branch) => descendant(branch, path))
      .filter((branch): branch is Node => branch !== undefined);
    if (branches.length) return unionNodes(branches);
  } else if (kind[0] === "array" && path[0] === null)
    return descendant(kind[1] as Node, path.slice(1));
  else if (kind[0] === "object") {
    for (const property of kind.slice(1))
      if (Array.isArray(property) && property[0] === path[0])
        return descendant(property[1] as Node, path.slice(1));
  }
  return undefined;
}

function inferredField(fields: readonly FieldManifest[], current: CurrentField): boolean {
  const currentPath: (string | null)[] = JSON.parse(normalizePath(current.name));
  for (const field of fields) {
    const prefix: (string | null)[] = JSON.parse(normalizePath(fieldPath(field)));
    if (
      currentPath.length <= prefix.length ||
      prefix.some((part, index) => part !== currentPath[index])
    )
      continue;
    const expected = descendant(
      JSON.parse(normalizeKind(field.type)) as Node,
      currentPath.slice(prefix.length),
    );
    if (expected) {
      if (
        current.assert !== undefined ||
        current.default !== undefined ||
        JSON.stringify(expected) !== normalizeKind(current.kind)
      )
        throw new Error("An inferred child field was modified outside zod-to-surreal");
      return true;
    }
  }
  return false;
}

export function migrate(
  tables: readonly TableManifest[],
  groups: ReadonlyMap<string, readonly string[]>,
  input: unknown,
): { surql: string; diagnostics: Diagnostic[] } {
  const snapshot = readSnapshot(input);
  const currentTables = new Map(snapshot.tables.map((table) => [table.name, table]));
  const statements: string[] = [];
  const diagnostics: Diagnostic[] = [];
  const preserve = (table: string, path: readonly string[], construct: string): void => {
    diagnostics.push({
      severity: "warning",
      table,
      path,
      construct,
      reason: "Existing definition was preserved; removals and renames require a manual migration",
    });
  };
  for (const table of tables) {
    const current = currentTables.get(table.name);
    if (!current) {
      statements.push(...(groups.get(table.name) ?? []));
      continue;
    }
    requireGeneratedTable(snapshot, current);
    const fields = new Map<string, CurrentField>();
    for (const field of current.definition.fields) {
      requireGeneratedField(table.name, field);
      const key = checked(table.name, [field.name], () => normalizePath(field.name));
      if (fields.has(key))
        fail(table.name, [field.name], "snapshot", "Ambiguous field paths in snapshot");
      fields.set(key, field);
    }
    const desiredPaths = new Set<string>();
    const previousFields = table.fields.map((field) => ({
      ...field,
      type: fields.get(normalizePath(fieldPath(field)))?.kind ?? field.type,
    }));
    for (const field of table.fields) {
      const key = normalizePath(fieldPath(field));
      desiredPaths.add(key);
      const previous = fields.get(key);
      if (previous) {
        if (!equivalentField(table.name, field, previous)) {
          if (!checked(table.name, field.path, () => safeWidening(field, previous)))
            fail(
              table.name,
              field.path,
              "migration",
              "Cannot prove this field change preserves existing values and representation; a manual migration is required",
            );
          statements.push(renderField(table.name, field, true));
        }
      } else {
        if (!acceptsNone(field.type))
          fail(
            table.name,
            field.path,
            "migration",
            "Adding a required field requires an explicit backfill; DEFAULT only applies to new records",
          );
        statements.push(renderField(table.name, field));
      }
    }
    for (const [key, field] of fields) {
      if (
        !desiredPaths.has(key) &&
        !checked(table.name, [field.name], () => inferredField(previousFields, field))
      )
        preserve(
          table.name,
          (JSON.parse(key) as (string | null)[]).map((part) => part ?? "*"),
          "field",
        );
    }
    const indexes = new Map(
      current.definition.indexes.map((index) => {
        requireGeneratedIndex(table.name, index);
        return [index.name, index] as const;
      }),
    );
    for (const index of table.indexes) {
      const previous = indexes.get(index.name);
      if (previous) {
        const desiredColumns = index.fields.map((path) =>
          normalizePath(path.map(identifier).join(".")),
        );
        const currentColumns = checked(table.name, [], () => previous.cols.map(normalizePath));
        if (
          previous.index !== (index.unique ? "UNIQUE" : "") ||
          JSON.stringify(desiredColumns) !== JSON.stringify(currentColumns)
        )
          fail(
            table.name,
            [],
            "migration",
            `Changing existing index ${index.name} requires a manual migration`,
          );
      } else statements.push(renderIndex(table.name, index));
    }
    for (const index of indexes.values())
      if (!table.indexes.some((desired) => desired.name === index.name))
        preserve(table.name, [], `index:${index.name}`);
  }
  for (const table of snapshot.tables)
    if (!tables.some((desired) => desired.name === table.name)) preserve(table.name, [], "table");
  diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([a.table, a.path, a.construct]),
      JSON.stringify([b.table, b.path, b.construct]),
    ),
  );
  return { surql: statements.length ? `${statements.join("\n")}\n` : "", diagnostics };
}
