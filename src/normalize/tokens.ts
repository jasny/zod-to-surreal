export interface Token {
  readonly kind: "name" | "quoted" | "string" | "number" | "variable" | "symbol";
  readonly value: string;
}

export class Tokens {
  private position = 0;
  private readonly tokens: Token[] = [];

  constructor(source: string) {
    for (let index = 0; index < source.length; ) {
      const rest = source.slice(index);
      const char = source[index] ?? "";
      if (/\s/u.test(char)) {
        index++;
        continue;
      }
      if (["'", '"', "`", "⟨"].includes(char)) {
        const end = char === "⟨" ? "⟩" : char;
        const kind = char === "`" || char === "⟨" ? "quoted" : "string";
        let value = "";
        let closed = false;
        index++;
        while (index < source.length) {
          const part = source[index++];
          if (part === end) {
            closed = true;
            break;
          }
          if (part !== "\\") {
            value += part;
            continue;
          }
          const escaped = source[index++];
          const escapes: Record<string, string> = {
            n: "\n",
            r: "\r",
            t: "\t",
            b: "\b",
            f: "\f",
            "0": "\0",
          };
          if (escaped === "u") {
            const braced = source[index] === "{";
            const match = (braced ? /^\{([0-9a-fA-F]{1,6})\}/ : /^([0-9a-fA-F]{4})/).exec(
              source.slice(index),
            );
            if (!match?.[1]) throw new Error("Invalid Unicode escape");
            value += String.fromCodePoint(Number.parseInt(match[1], 16));
            index += match[0].length;
          } else if (escaped && Object.hasOwn(escapes, escaped)) value += escapes[escaped];
          else if (escaped && ["\\", "'", '"', "`", "⟩", "/"].includes(escaped)) value += escaped;
          else throw new Error("Unsupported quoted escape");
        }
        if (!closed) throw new Error("Unterminated quoted value");
        this.tokens.push({ kind, value });
        continue;
      }
      const number = /^(?:\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?:f)?/.exec(rest);
      if (number) {
        this.tokens.push({ kind: "number", value: number[0] });
        index += number[0].length;
        continue;
      }
      const name = /^(\$?)[\p{L}_][\p{L}\p{N}_]*/u.exec(rest);
      if (name) {
        this.tokens.push({ kind: name[1] ? "variable" : "name", value: name[0] });
        index += name[0].length;
        continue;
      }
      const symbol = /^(?:::|<=|>=|!=|<>|[{}()[\],.:|<>+=*/!-])/.exec(rest);
      if (!symbol) throw new Error(`Unsupported schema syntax near ${rest.slice(0, 24)}`);
      this.tokens.push({ kind: "symbol", value: symbol[0] });
      index += symbol[0].length;
    }
  }

  peek(): Token | undefined {
    return this.tokens[this.position];
  }

  take(): Token {
    const token = this.tokens[this.position++];
    if (!token) throw new Error("Unexpected end of schema expression");
    return token;
  }

  is(value: string): boolean {
    const token = this.peek();
    return (
      token !== undefined &&
      token.kind !== "quoted" &&
      token.kind !== "string" &&
      token.value.toUpperCase() === value.toUpperCase()
    );
  }

  accept(value: string): boolean {
    if (!this.is(value)) return false;
    this.take();
    return true;
  }

  expect(value: string): void {
    if (!this.accept(value)) throw new Error(`Expected ${value} in schema expression`);
  }

  done(): void {
    if (this.peek()) throw new Error("Unexpected trailing schema syntax");
  }
}

export type Node = string | readonly Node[];

export function numberNode(text: string, negative = false): Node {
  const float = /[.ef]/i.test(text);
  if (!float) return ["integer", `${negative ? "-" : ""}${BigInt(text).toString()}`];
  const value = Number(text.replace(/f$/, "")) * (negative ? -1 : 1);
  if (!Number.isFinite(value)) throw new Error("Nonfinite schema number");
  return ["float", Object.is(value, -0) ? "-0" : String(value)];
}
