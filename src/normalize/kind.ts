import { compare } from "../sql.js";
import { type Node, numberNode, Tokens } from "./tokens.js";

export function unionNodes(nodes: readonly Node[]): Node {
  const flat = nodes.flatMap((node): readonly Node[] =>
    Array.isArray(node) && node[0] === "union" ? node.slice(1) : [node],
  );
  const unique = [...new Map(flat.map((node) => [JSON.stringify(node), node])).values()];
  return unique.length === 1 ? (unique[0] as Node) : ["union", ...unique];
}

export function readKind(tokens: Tokens): Node {
  const options: Node[] = [];
  do {
    if (tokens.accept("{")) {
      const properties: [string, Node][] = [];
      if (!tokens.accept("}")) {
        do {
          const name = tokens.take();
          if (!["name", "quoted", "string"].includes(name.kind))
            throw new Error("Unsupported object property");
          tokens.expect(":");
          properties.push([name.value, readKind(tokens)]);
        } while (tokens.accept(","));
        tokens.expect("}");
      }
      options.push(["object", ...properties.sort(([a], [b]) => compare(a, b))]);
      continue;
    }
    const negative = tokens.accept("-");
    const token = tokens.take();
    if (token.kind === "number") options.push(["literal", numberNode(token.value, negative)]);
    else if (negative) throw new Error("Expected numeric literal");
    else if (token.kind === "string") options.push(["literal", ["string", token.value]]);
    else if (token.kind === "name" && ["true", "false"].includes(token.value))
      options.push(["literal", token.value]);
    else if (
      token.kind === "name" &&
      ["string", "bool", "int", "float", "object", "datetime", "none", "null", "regex"].includes(
        token.value,
      )
    )
      options.push(["kind", token.value]);
    else if (token.kind === "name" && token.value === "array") {
      tokens.expect("<");
      options.push(["array", readKind(tokens)]);
      tokens.expect(">");
    } else if (token.kind === "name" && token.value === "record") {
      tokens.expect("<");
      const table = tokens.take();
      if (table.kind !== "name" && table.kind !== "quoted")
        throw new Error("Expected a record table name");
      tokens.expect(">");
      options.push(["record", table.value]);
    } else throw new Error("Unsupported schema kind");
  } while (tokens.accept("|"));
  return unionNodes(options);
}

export function normalizeKind(source: string): string {
  const tokens = new Tokens(source);
  const node = readKind(tokens);
  tokens.done();
  return JSON.stringify(node);
}

export function acceptsNone(source: string): boolean {
  const node: unknown = JSON.parse(normalizeKind(source));
  const visit = (value: unknown): boolean =>
    Array.isArray(value) &&
    ((value[0] === "kind" && value[1] === "none") ||
      (value[0] === "union" && value.slice(1).some(visit)));
  return visit(node);
}

export function normalizePath(source: string): string {
  const tokens = new Tokens(source);
  const path: (string | null)[] = [];
  do {
    const token = tokens.take();
    if (token.kind === "symbol" && token.value === "*") path.push(null);
    else if (token.kind === "name" || token.kind === "quoted") path.push(token.value);
    else throw new Error("Unsupported field path");
  } while (tokens.accept("."));
  tokens.done();
  return JSON.stringify(path);
}
