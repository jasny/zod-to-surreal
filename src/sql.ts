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
