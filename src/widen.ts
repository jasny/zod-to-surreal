import type { FieldManifest } from "./model.js";
import { normalizeExpression } from "./normalize/expression.js";
import { normalizeKind } from "./normalize/kind.js";
import type { Node } from "./normalize/tokens.js";
import type { CurrentField } from "./snapshot.js";
import { literal } from "./sql.js";

const TRUE: Node = ["constant", "true"];
const FALSE: Node = ["constant", "false"];
const same = (a: Node | undefined, b: Node | undefined): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
const tag = (node: Node): Node | undefined => (typeof node === "string" ? undefined : node[0]);
const part = (node: Node, index: number): Node =>
  typeof node === "string" ? "" : (node[index] ?? "");
const branches = (node: Node): readonly Node[] =>
  tag(node) === "union" ? (node as readonly Node[]).slice(1) : [node];

function family(kind: Node): string | undefined {
  if (tag(kind) === "literal") {
    const value = part(kind, 1);
    if (value === "true" || value === "false") return "bool";
    return tag(value) === "integer"
      ? "int"
      : tag(value) === "float"
        ? "float"
        : tag(value) === "string"
          ? "string"
          : undefined;
  }
  if (tag(kind) === "kind") return String(part(kind, 1));
  if (["array", "object", "record"].includes(String(tag(kind)))) return String(tag(kind));
  return undefined;
}

function covers(old: Node, desired: Node): boolean {
  if (same(old, desired)) return true;
  if (tag(old) === "array" && tag(desired) === "array")
    return widerKind(part(old, 1), part(desired, 1));
  // Object shape changes stay manual; wrapping an unchanged object is supported.
  return false;
}

function widerKind(old: Node, desired: Node): boolean {
  if (same(old, desired)) return true;
  const targets = branches(desired);
  return branches(old).every((previous) => {
    const match = targets.findIndex((target) => covers(previous, target));
    if (match < 0) return false;
    const numeric = family(previous);
    if (
      ["array", "object"].includes(numeric ?? "") &&
      targets
        .slice(0, match)
        .some((target) => family(target) === numeric && !same(target, previous))
    )
      return false;
    return (
      !["int", "float"].includes(numeric ?? "") ||
      targets
        .slice(0, match)
        .every(
          (target) =>
            !["int", "float"].includes(family(target) ?? "") || family(target) === numeric,
        )
    );
  });
}

function kindAt(expression: Node, root: Node): Node | undefined {
  if (same(expression, ["variable", "$value"])) return root;
  if (tag(expression) !== "index" || tag(part(expression, 2)) !== "string") return undefined;
  const parent = kindAt(part(expression, 1), root);
  if (!parent || tag(parent) !== "object") return undefined;
  const property = (parent as readonly Node[])
    .slice(1)
    .find((entry) => part(entry, 0) === part(part(expression, 2), 1));
  return property ? part(property, 1) : ["kind", "none"];
}

function valueOfKind(kind: Node | undefined): Node | undefined {
  if (!kind) return undefined;
  if (tag(kind) === "kind" && ["none", "null"].includes(String(part(kind, 1))))
    return ["constant", part(kind, 1)];
  return undefined;
}

function comparison(a: Node, b: Node): number | undefined {
  const type = tag(a);
  if (
    ["integer", "float"].includes(String(type)) &&
    ["integer", "float"].includes(String(tag(b)))
  ) {
    const left = Number(part(a, 1));
    const right = Number(part(b, 1));
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (type === "datetime" && tag(b) === "datetime") {
    const left = BigInt(String(part(a, 1))) * 1_000_000_000n + BigInt(String(part(a, 2)));
    const right = BigInt(String(part(b, 1))) * 1_000_000_000n + BigInt(String(part(b, 2)));
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (type === "string" && tag(b) === "string")
    return String(part(a, 1)) < String(part(b, 1))
      ? -1
      : String(part(a, 1)) > String(part(b, 1))
        ? 1
        : 0;
  if (type === "constant" && tag(b) === "constant") return same(a, b) ? 0 : undefined;
  return undefined;
}

function testComparison(operator: string, order: number): boolean {
  return operator === "="
    ? order === 0
    : operator === "!="
      ? order !== 0
      : operator === ">"
        ? order > 0
        : operator === ">="
          ? order >= 0
          : operator === "<"
            ? order < 0
            : order <= 0;
}

function simplify(node: Node, root: Node): Node {
  const value = valueOfKind(kindAt(node, root));
  if (value) return value;
  if (typeof node === "string") return node;
  if (node[0] === "call") {
    const name = part(part(node, 1), 1);
    const argument = part(node, 2);
    const kind = kindAt(argument, root);
    if (typeof name === "string" && name.startsWith("type::is_") && kind) {
      const wanted = name.slice("type::is_".length);
      const results = branches(kind).map((branch) =>
        wanted === "number"
          ? ["int", "float"].includes(family(branch) ?? "")
          : family(branch) === wanted,
      );
      if (results.every(Boolean)) return TRUE;
      if (results.every((result) => !result)) return FALSE;
    }
    if (name === "record::tb" && kind && tag(kind) === "record") return ["string", part(kind, 1)];
    if (name === "math::floor" && kind && family(kind) === "int") return simplify(argument, root);
  }
  const children = node.slice(1).map((child) => simplify(child, root));
  const [a = "", b = "", c = ""] = children;
  if (node[0] === "and" || node[0] === "or") {
    const annihilator = node[0] === "and" ? FALSE : TRUE;
    const neutral = node[0] === "and" ? TRUE : FALSE;
    if (children.some((child) => same(child, annihilator))) return annihilator;
    const remaining = children.filter((child) => !same(child, neutral));
    return remaining.length === 0
      ? neutral
      : remaining.length === 1
        ? (remaining[0] as Node)
        : [node[0], ...remaining];
  }
  if (node[0] === "if") return same(a, TRUE) ? b : same(a, FALSE) ? c : [node[0], ...children];
  if (node[0] === "not" && (same(a, TRUE) || same(a, FALSE))) return same(a, TRUE) ? FALSE : TRUE;
  if (["=", "!=", ">", ">=", "<", "<="].includes(String(node[0]))) {
    const order = comparison(a, b);
    if (order !== undefined) return testComparison(String(node[0]), order) ? TRUE : FALSE;
    if ((node[0] === "=" || node[0] === "!=") && same(a, b)) return node[0] === "=" ? TRUE : FALSE;
    if (
      (node[0] === "=" || node[0] === "!=") &&
      ["none", "null"].includes(String(part(b, 1))) &&
      tag(b) === "constant"
    ) {
      const kind = kindAt(part(node, 1), root);
      if (kind && branches(kind).every((branch) => family(branch) !== part(b, 1)))
        return node[0] === "=" ? FALSE : TRUE;
    }
  }
  if (
    node[0] === "inside" &&
    tag(b) === "array" &&
    ["string", "integer", "float", "constant"].includes(String(tag(a)))
  ) {
    return (b as readonly Node[]).slice(1).some((entry) => comparison(a, entry) === 0)
      ? TRUE
      : FALSE;
  }
  return [node[0] ?? "", ...children];
}

function weakerBound(fact: Node, target: Node): boolean {
  const sourceOperator = String(tag(fact));
  const targetOperator = String(tag(target));
  const lower = [">", ">="];
  const upper = ["<", "<="];
  if (!same(part(fact, 1), part(target, 1))) return false;
  const order = comparison(part(fact, 2), part(target, 2));
  if (order === undefined) return false;
  if (sourceOperator === "=" && [...lower, ...upper].includes(targetOperator))
    return testComparison(targetOperator, order);
  if (lower.includes(sourceOperator) && lower.includes(targetOperator))
    return order > 0 || (order === 0 && (sourceOperator === ">" || targetOperator === ">="));
  if (upper.includes(sourceOperator) && upper.includes(targetOperator))
    return order < 0 || (order === 0 && (sourceOperator === "<" || targetOperator === "<="));
  return false;
}

function implies(source: Node, target: Node): boolean {
  if (same(source, FALSE) || same(target, TRUE) || same(source, target)) return true;
  if (tag(source) === "or")
    return (source as readonly Node[]).slice(1).every((branch) => implies(branch, target));
  const facts = tag(source) === "and" ? (source as readonly Node[]).slice(1) : [source];
  const prove = (node: Node): boolean => {
    if (same(node, TRUE) || facts.some((fact) => same(fact, node) || weakerBound(fact, node)))
      return true;
    if (tag(node) === "and") return (node as readonly Node[]).slice(1).every(prove);
    if (tag(node) === "or") return (node as readonly Node[]).slice(1).some(prove);
    if (tag(node) === "if") return prove(part(node, 2)) && prove(part(node, 3));
    return false;
  };
  return prove(target);
}

export function safeWidening(desired: FieldManifest, current: CurrentField): boolean {
  const oldDefault =
    current.default === undefined ? undefined : normalizeExpression(current.default);
  const nextDefault = Object.hasOwn(desired, "default")
    ? normalizeExpression(literal(desired.default))
    : undefined;
  if (oldDefault !== nextDefault) return false;
  const oldKind = JSON.parse(normalizeKind(current.kind)) as Node;
  const nextKind = JSON.parse(normalizeKind(desired.type)) as Node;
  if (!widerKind(oldKind, nextKind)) return false;
  const previous =
    current.assert === undefined ? TRUE : (JSON.parse(normalizeExpression(current.assert)) as Node);
  const next =
    desired.assertions.length === 0
      ? TRUE
      : (JSON.parse(normalizeExpression(desired.assertions.join(" AND "))) as Node);
  return branches(oldKind).every((kind) => implies(simplify(previous, kind), simplify(next, kind)));
}
