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
      inClass = true;
      if (pattern.source[i + 1] === "^" && pattern.flags !== "u") reject();
      result += char;
    } else if (char === "]") {
      inClass = false;
      result += char;
    } else if (!inClass && char === ".") {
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
