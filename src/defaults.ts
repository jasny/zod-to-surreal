import { compare } from "./sql.js";

export function serializable(value: unknown, ancestors: ReadonlySet<object> = new Set()): unknown {
  if (
    value === null ||
    typeof value === "boolean" ||
    (typeof value === "string" && !/[\p{Cs}]/u.test(value)) ||
    (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0))
  )
    return value;
  if (typeof value !== "object" || ancestors.has(value))
    throw new Error("Expected an acyclic JSON value with finite numbers and valid Unicode strings");
  const next = new Set(ancestors).add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(value).some((key) => typeof key === "symbol") ||
    Object.values(descriptors).some((descriptor) => !Object.hasOwn(descriptor, "value"))
  )
    throw new Error("Defaults must not contain symbols or accessors");
  if (Array.isArray(value)) return value.map((entry) => serializable(entry, next));
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    throw new Error("Expected a plain JSON object");
  return Object.fromEntries(
    Object.keys(value)
      .sort(compare)
      .map((key) => {
        if (/[\p{Cs}]/u.test(key)) throw new Error("Invalid Unicode key");
        return [key, serializable(descriptors[key]?.value, next)];
      }),
  );
}
