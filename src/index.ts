export { surrealDate } from "./dates.js";
export { defineTable, generateSurrealSchema } from "./generate.js";
export { recordLink } from "./links.js";
export type {
  Diagnostic,
  FieldManifest,
  GenerationOptions,
  GenerationResult,
  IndexDefinition,
  IndexManifest,
  ReferenceManifest,
  TableDefinition,
  TableManifest,
} from "./model.js";
export { SchemaGenerationError } from "./model.js";
export { SCHEMA_INFO_QUERY } from "./schema-info.js";
export { fromSurrealRecord, toSurrealRecord } from "./wire.js";
