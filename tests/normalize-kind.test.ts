import { expect, test } from "vitest";
import { acceptsNone, normalizeKind, normalizePath } from "../src/normalize/kind.js";

test("type normalization reconciles database quoting, object order, and float formatting", () => {
  expect(normalizeKind('array<{ ⟨a.b⟩: "x" | "y", n: float }>')).toBe(
    normalizeKind("array<{ n: float, \"a.b\": 'x' | 'y' }>"),
  );
  expect(normalizeKind("1e20f")).toBe(normalizeKind("100000000000000000000f"));
  expect(normalizeKind("1f")).not.toBe(normalizeKind("1"));
  expect(normalizeKind("int | float")).not.toBe(normalizeKind("float | int"));
});

test("absence is detected only at the top level of a type", () => {
  expect(acceptsNone("none | null | { name: string }")).toBe(true);
  expect(acceptsNone("array<none | string>")).toBe(false);
  expect(acceptsNone("{ name: none | string }")).toBe(false);
});

test("path normalization distinguishes quoted names from nested and wildcard paths", () => {
  expect(normalizePath("⟨a.b⟩")).toBe(normalizePath("`a.b`"));
  expect(normalizePath("a.b")).not.toBe(normalizePath("`a.b`"));
  expect(normalizePath("dict.*")).not.toBe(normalizePath("dict.`*`"));
  expect(normalizeKind("record<⟨a;b`⟩>")).toBe(normalizeKind("record<`a;b\\``>"));
});

test.each([
  "any",
  "option<string>",
  "string; REMOVE TABLE user",
  "record<1>",
  "{ 1: string }",
  "-string",
  "'unterminated",
  "'\\q'",
  "'\\uXYZW'",
  "array<string",
  "string ?",
  "1e999f",
])("unsupported or malformed snapshot type is rejected: %s", (source) => {
  expect(() => normalizeKind(source)).toThrow();
});
