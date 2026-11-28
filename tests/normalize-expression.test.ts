import { expect, test } from "vitest";
import { normalizeExpression } from "../src/normalize/expression.js";

test.each([
  [
    '($value = NONE OR (($value = NULL OR (string::len($value["name"]) <= 3))))',
    "$value = NONE OR $value = NULL OR string::len($value['name']) <= 3",
  ],
  [
    'array::len($value[WHERE NOT ($this IN ["a"] AND $this != "b")]) = 0',
    "array::len($value[WHERE not($this INSIDE ['a'] AND $this <> 'b')]) = 0",
  ],
  [
    "(IF type::is_object($value) THEN (true) ELSE false END)",
    "(IF type::is_object($value) THEN true ELSE false END)",
  ],
  ["$value >= -1e20f", "$value >= -100000000000000000000f"],
  ['$value >= d"0000-01-01T00:00:00.000Z"', "$value >= d'0000-01-01T00:00:00Z'"],
  ['{ "b": [1, 2f], "a": "x" }', "{ a: 'x', b: [1, 2.0f] }"],
  [
    'string::matches($value, <regex>"\\\\A[a-z]+\\\\z")',
    "string::matches($value, <regex> '\\\\A[a-z]+\\\\z')",
  ],
  ["$value.name", '$value["name"]'],
  ['"\\u0000\\ud83d\\ude00"', "'\\u{0}😀'"],
])("normalizes engine formatting without losing structure: %s", (source, canonical) => {
  expect(normalizeExpression(source)).toBe(normalizeExpression(canonical));
});

test("normalization retains precedence, literal content and numeric representation", () => {
  expect(normalizeExpression("($value = 1 OR $value = 2) AND $value > 0")).not.toBe(
    normalizeExpression("$value = 1 OR ($value = 2 AND $value > 0)"),
  );
  expect(normalizeExpression('"AND"')).not.toBe(normalizeExpression('"and"'));
  expect(normalizeExpression("1")).not.toBe(normalizeExpression("1f"));
});

test.each([
  "$value; REMOVE TABLE user",
  "$value =",
  "IF true THEN false END",
  "{ 1: 2 }",
  "(",
  "[] junk",
])("rejects malformed or unsupported expression syntax: %s", (source) => {
  expect(() => normalizeExpression(source)).toThrow();
});
