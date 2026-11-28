import { DateTime } from "surrealdb";
import { compare } from "../sql.js";
import { readKind } from "./kind.js";
import { type Node, numberNode, Tokens } from "./tokens.js";

const operators: Record<string, { precedence: number; name: string }> = {
  OR: { precedence: 1, name: "or" },
  AND: { precedence: 2, name: "and" },
  "=": { precedence: 3, name: "=" },
  "!=": { precedence: 3, name: "!=" },
  "<>": { precedence: 3, name: "!=" },
  "<": { precedence: 3, name: "<" },
  ">": { precedence: 3, name: ">" },
  "<=": { precedence: 3, name: "<=" },
  ">=": { precedence: 3, name: ">=" },
  IN: { precedence: 3, name: "inside" },
  INSIDE: { precedence: 3, name: "inside" },
  ALLINSIDE: { precedence: 3, name: "allinside" },
};

function binary(operator: string, left: Node, right: Node): Node {
  if (operator !== "and" && operator !== "or") return [operator, left, right];
  const children = (node: Node): readonly Node[] =>
    Array.isArray(node) && node[0] === operator ? node.slice(1) : [node];
  return [operator, ...children(left), ...children(right)];
}

function readExpression(tokens: Tokens, minimum = 0): Node {
  let left = prefix(tokens);
  while (tokens.peek()?.kind === "symbol" || tokens.peek()?.kind === "name") {
    const operator = operators[tokens.peek()?.value.toUpperCase() ?? ""];
    if (!operator || operator.precedence < minimum) break;
    tokens.take();
    left = binary(operator.name, left, readExpression(tokens, operator.precedence + 1));
  }
  return left;
}

function prefix(tokens: Tokens): Node {
  let node: Node;
  if (tokens.accept("NOT") || tokens.accept("!")) node = ["not", readExpression(tokens, 4)];
  else if (tokens.accept("-")) {
    const token = tokens.peek();
    node =
      token?.kind === "number"
        ? numberNode(tokens.take().value, true)
        : ["negative", readExpression(tokens, 4)];
  } else if (tokens.accept("IF")) {
    const condition = readExpression(tokens);
    tokens.expect("THEN");
    const yes = readExpression(tokens);
    tokens.expect("ELSE");
    const no = readExpression(tokens);
    tokens.expect("END");
    node = ["if", condition, yes, no];
  } else if (tokens.accept("(")) {
    node = readExpression(tokens);
    tokens.expect(")");
  } else if (tokens.accept("<")) {
    const kind = readKind(tokens);
    tokens.expect(">");
    node = ["cast", kind, prefix(tokens)];
  } else if (tokens.accept("[")) {
    const values: Node[] = [];
    if (!tokens.accept("]")) {
      do {
        values.push(readExpression(tokens));
      } while (tokens.accept(","));
      tokens.expect("]");
    }
    node = ["array", ...values];
  } else if (tokens.accept("{")) {
    const properties: [string, Node][] = [];
    if (!tokens.accept("}")) {
      do {
        const key = tokens.take();
        if (!["name", "quoted", "string"].includes(key.kind))
          throw new Error("Unsupported object key");
        tokens.expect(":");
        properties.push([key.value, readExpression(tokens)]);
      } while (tokens.accept(","));
      tokens.expect("}");
    }
    node = ["object", ...properties.sort(([a], [b]) => compare(a, b))];
  } else {
    const token = tokens.take();
    if (token.kind === "number") node = numberNode(token.value);
    else if (token.kind === "string") node = ["string", token.value];
    else if (token.kind === "variable") node = ["variable", token.value];
    else if (token.kind === "name" && token.value === "d" && tokens.peek()?.kind === "string") {
      node = ["datetime", ...new DateTime(tokens.take().value).toCompact().map(String)];
    } else if (
      token.kind === "name" &&
      ["NONE", "NULL", "TRUE", "FALSE"].includes(token.value.toUpperCase())
    )
      node = ["constant", token.value.toLowerCase()];
    else if (token.kind === "name" || token.kind === "quoted") node = ["name", token.value];
    else throw new Error("Unsupported schema expression");
  }

  while (true) {
    if (tokens.accept("::")) {
      const member = tokens.take();
      if (!Array.isArray(node) || node[0] !== "name" || member.kind !== "name")
        throw new Error("Unsupported function path");
      node = ["name", `${node[1]}::${member.value}`];
    } else if (tokens.accept("(")) {
      const arguments_: Node[] = [];
      if (!tokens.accept(")")) {
        do {
          arguments_.push(readExpression(tokens));
        } while (tokens.accept(","));
        tokens.expect(")");
      }
      node = ["call", node, ...arguments_];
    } else if (tokens.accept("[")) {
      const filter = tokens.accept("WHERE");
      node = [filter ? "filter" : "index", node, readExpression(tokens)];
      tokens.expect("]");
    } else if (tokens.accept(".")) {
      const property = tokens.take();
      if (property.kind !== "name" && property.kind !== "quoted")
        throw new Error("Unsupported property access");
      node = ["index", node, ["string", property.value]];
    } else break;
  }
  return node;
}

export function normalizeExpression(source: string): string {
  const tokens = new Tokens(source);
  const node = readExpression(tokens);
  tokens.done();
  return JSON.stringify(node);
}
