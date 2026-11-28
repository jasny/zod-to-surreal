import type { $ZodObject } from "zod/v4/core";

export interface TableDefinition {
  readonly name: string;
  readonly schema: $ZodObject;
  readonly indexes?: readonly IndexDefinition[];
}

export interface IndexDefinition {
  readonly name: string;
  readonly fields: readonly (string | readonly string[])[];
  readonly unique?: boolean;
}

export interface IndexManifest {
  readonly name: string;
  readonly fields: readonly (readonly string[])[];
  readonly unique: boolean;
}

export interface Diagnostic {
  readonly severity: "error" | "warning";
  readonly table: string;
  readonly path: readonly string[];
  readonly construct: string;
  readonly reason: string;
}

export class SchemaGenerationError extends Error {
  constructor(readonly diagnostics: readonly Diagnostic[]) {
    super(
      diagnostics
        .map(
          (d) =>
            `${d.table}${d.path.length ? `.${d.path.join(".")}` : ""}: ${d.construct}: ${d.reason}`,
        )
        .join("\n"),
    );
    this.name = "SchemaGenerationError";
  }
}

export interface FieldManifest {
  readonly path: readonly string[];
  readonly type: string;
  readonly assertions: readonly string[];
  readonly references?: readonly ReferenceManifest[];
  readonly default?: unknown;
}

export interface ReferenceManifest {
  readonly table: string;
  readonly path: readonly string[];
}

export interface TableManifest {
  readonly name: string;
  readonly fields: readonly FieldManifest[];
  readonly references: readonly string[];
  readonly indexes: readonly IndexManifest[];
}

export interface GenerationResult {
  readonly surql: string;
  readonly manifest: {
    readonly surrealdbMajor: 4;
    readonly tables: readonly TableManifest[];
  };
  readonly diagnostics: readonly Diagnostic[];
}

export interface GenerationOptions {
  readonly current?: unknown;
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
