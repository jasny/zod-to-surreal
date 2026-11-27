import { fail } from "./model.js";

export function regexAssertion(
  pattern: RegExp,
  value: string,
  table: string,
  path: readonly string[],
): string {
  const reject = (): never =>
    fail(
      table,
      path,
      "regex",
      "Unsupported regex: use the documented ASCII subset with no flags or only u",
    );
  if (pattern.flags !== "" && pattern.flags !== "u") reject();
  if (/[^\x20-\x7e]/.test(pattern.source)) reject();
  let result = "";
  let inClass = false;
  let classStart = -1;
  let expansion = pattern.source.length;
  for (let i = 0; i < pattern.source.length; i++) {
    const char = pattern.source[i];
    if (char === "\\") {
      const escaped = pattern.source[++i];
      if (escaped === "d" || escaped === "w") {
        const range = escaped === "d" ? "0-9" : "A-Za-z0-9_";
        result += inClass ? range : `[${range}]`;
      } else if (escaped && "^$\\.*+?()[]{}|/-nrtf".includes(escaped)) {
        result += escaped === "/" ? "/" : `\\${escaped}`;
      } else reject();
    } else if (char === "[") {
      if (inClass) {
        result += "\\[";
        continue;
      }
      inClass = true;
      classStart = i;
      if (pattern.source[i + 1] === "^" && pattern.flags !== "u") reject();
      result += char;
    } else if (char === "]") {
      if (!inClass) {
        result += "\\]";
        continue;
      }
      if (["", "^"].includes(pattern.source.slice(classStart + 1, i))) reject();
      inClass = false;
      result += char;
    } else if (inClass && char && "&~-".includes(char) && pattern.source[i + 1] === char) reject();
    else if (!inClass && char === "{") {
      const quantifier = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.source.slice(i));
      if (!quantifier) reject();
      const text = quantifier?.[0] ?? "";
      const bound = Math.max(Number(quantifier?.[1]), Number(quantifier?.[2] || quantifier?.[1]));
      expansion *= Math.max(bound, 1);
      if (bound > 1000 || expansion > 1_000_000) reject();
      result += text;
      i += text.length - 1;
    } else if (!inClass && char === "}") reject();
    else if (!inClass && char === ".") {
      if (pattern.flags !== "u") reject();
      result += "[^\\n\\r\\x{2028}\\x{2029}]";
    } else if (!inClass && char === "$") result += "\\z";
    else if (!inClass && char === "^") result += "\\A";
    else if (
      !inClass &&
      char === "(" &&
      pattern.source[i + 1] === "?" &&
      pattern.source[i + 2] !== ":"
    )
      reject();
    else result += char;
  }
  return `string::matches(${value}, <regex>${JSON.stringify(result)})`;
}
