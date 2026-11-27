import { escapeIdent } from "surrealdb";

export function identifier(value: string): string {
  if (!value || /[\p{Cc}\p{Cs}]/u.test(value)) {
    throw new Error(
      "Identifiers must be nonempty strings without control characters or unpaired surrogates",
    );
  }
  return escapeIdent(value);
}

export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function literal(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (Object.is(value, -0)) return "-0.0f";
    return `${JSON.stringify(value)}${Number.isSafeInteger(value) ? "" : "f"}`;
  }
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(", ")}]`;
  if (typeof value === "object" && value !== null)
    return `{ ${Object.keys(value)
      .sort(compare)
      .map((key) => `${JSON.stringify(key)}: ${literal((value as Record<string, unknown>)[key])}`)
      .join(", ")} }`;
  throw new Error("Unsupported SurrealQL literal");
}
