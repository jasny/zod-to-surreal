import {
  type $ZodCheckDef,
  $ZodCheckMinLength,
  type $ZodType,
  type $ZodTypes,
  safeParse,
  util,
} from "zod/v4/core";
import { compileDate } from "./dates.js";
import { serializable } from "./defaults.js";
import { linkedTable } from "./links.js";
import { type FieldManifest, fail, type ReferenceManifest } from "./model.js";
import { regexAssertion } from "./regex.js";
import { compare, identifier, literal } from "./sql.js";

const lengthWhen = new $ZodCheckMinLength({ check: "min_length", minimum: 0 })._zod.def.when;

interface CompiledField extends FieldManifest {
  readonly matches: string;
  readonly dictionaryValue?: FieldManifest;
  readonly references: readonly ReferenceManifest[];
}

export function compile(
  schema: $ZodType,
  table: string,
  path: readonly string[],
  value = "$value",
  ancestors: ReadonlySet<$ZodType> = new Set(),
  defaults: Map<object, unknown> = new Map(),
): CompiledField {
  const field = compileInner(schema, table, path, value, ancestors, defaults);
  const def = schema._zod.def;
  const guard =
    def.type === "string"
      ? `type::is_string(${value})`
      : def.type === "boolean"
        ? `type::is_bool(${value})`
        : `type::is_number(${value})${field.type === "int" ? ` AND math::floor(${value}) = ${value}` : ""}`;
  return {
    ...field,
    references: [
      ...new Map(
        (field.references ?? []).map((reference) => [JSON.stringify(reference), reference]),
      ).values(),
    ].sort(
      (a, b) =>
        compare(a.table, b.table) || compare(JSON.stringify(a.path), JSON.stringify(b.path)),
    ),
    matches:
      field.matches ??
      `(IF ${guard} THEN (${field.assertions.join(" AND ") || "true"}) ELSE false END)`,
  };
}

function compileInner(
  schema: $ZodType,
  table: string,
  path: readonly string[],
  value = "$value",
  ancestors: ReadonlySet<$ZodType> = new Set(),
  defaults: Map<object, unknown> = new Map(),
): FieldManifest & { matches?: string; dictionaryValue?: FieldManifest } {
  if (ancestors.has(schema)) fail(table, path, "cycle", "Recursive schemas are not supported");
  const next = new Set(ancestors).add(schema);
  const def = (schema as $ZodTypes)._zod.def;
  const date = compileDate(schema, table, path, value);
  if (date) return date;
  if (def.type === "default") {
    if (path.length !== 1 || def.checks?.length)
      fail(
        table,
        path,
        "default",
        "Defaults currently require a top-level field without custom checks",
      );
    const inner = compile(def.innerType, table, path, value, next, defaults);
    let snapshot: unknown;
    try {
      if (!defaults.has(def)) defaults.set(def, def.defaultValue);
      snapshot = serializable(defaults.get(def));
      const parsed = safeParse(def.innerType, snapshot);
      if (!parsed.success || JSON.stringify(serializable(parsed.data)) !== JSON.stringify(snapshot))
        fail(table, path, "default", "Default must already be valid parsed output");
    } catch (error) {
      return fail(
        table,
        path,
        "default",
        error instanceof Error ? error.message : "Default getter failed",
      );
    }
    return { ...inner, default: snapshot };
  }
  const target = linkedTable(schema);
  if (target !== undefined) {
    const matches = `(IF type::is_record(${value}) THEN (record::tb(${value}) = ${JSON.stringify(target)} AND ((type::is_string(record::id(${value})) AND string::len(record::id(${value})) > 0) OR (type::is_int(record::id(${value})) AND record::id(${value}) >= -9007199254740991 AND record::id(${value}) <= 9007199254740991))) ELSE false END)`;
    return {
      path,
      type: `record<${identifier(target)}>`,
      assertions: [matches],
      matches,
      references: [{ table: target, path }],
    };
  }
  if (def.type === "record") {
    if (path.length !== 1)
      fail(table, path, "record", "Dictionaries currently require a top-level field");
    const key = (def.keyType as $ZodTypes)._zod.def;
    if (
      key.type !== "string" ||
      key.coerce ||
      "format" in key ||
      key.checks?.length ||
      def.checks?.length
    )
      fail(table, path, "record", "Expected plain string keys and no custom record checks");
    const inner = compile(def.valueType, table, [...path, "*"], "$this", next, defaults);
    const assertions = [`array::len(object::values(${value})[WHERE NOT (${inner.matches})]) = 0`];
    return {
      path,
      type: "object",
      assertions,
      matches: `(IF type::is_object(${value}) THEN (${assertions.join(" AND ")}) ELSE false END)`,
      dictionaryValue: { path: [...path, "*"], type: inner.type, assertions: [] },
      references: inner.references,
    };
  }
  if (def.type === "union") {
    if (def.checks?.length) fail(table, path, "union", "Custom union checks are not supported");
    if (!def.options.length) fail(table, path, "union", "Empty unions are not supported");
    const branches = def.options.map((option) =>
      compile(option, table, path, value, next, defaults),
    );
    if (branches.some((branch) => branch.dictionaryValue))
      fail(table, path, "union", "Dictionaries inside unions are not supported");
    const matches = `(${[...new Set(branches.map((branch) => branch.matches))].sort(compare).join(" OR ")})`;
    return {
      path,
      type: [...new Set(branches.map((branch) => branch.type))].sort(compare).join(" | "),
      assertions: [matches],
      matches,
      references: branches.flatMap((branch) => branch.references),
    };
  }
  if (def.type === "object") {
    if (def.checks?.length || (def.catchall && def.catchall._zod.def.type !== "never"))
      fail(table, path, "object", "Expected named properties without catchalls or custom checks");
    const properties: string[] = [];
    const assertions: string[] = [];
    const predicates: string[] = [];
    const references: ReferenceManifest[] = [];
    for (const key of Object.keys(def.shape).sort(compare)) {
      let quoted: string;
      try {
        quoted = identifier(key);
      } catch {
        return fail(table, [...path, key], "identifier", "Invalid nested property name");
      }
      const child = compile(
        def.shape[key] as $ZodType,
        table,
        [...path, key],
        `${value}[${JSON.stringify(key)}]`,
        next,
        defaults,
      );
      properties.push(`${quoted}: ${child.type}`);
      assertions.push(...child.assertions);
      predicates.push(child.matches);
      references.push(...child.references);
    }
    return {
      path,
      type: `{ ${properties.join(", ")} }`,
      assertions,
      references,
      matches: `(IF type::is_object(${value}) THEN (object::keys(${value}) ALLINSIDE ${JSON.stringify(Object.keys(def.shape).sort(compare))}${predicates.length ? ` AND ${predicates.join(" AND ")}` : ""}) ELSE false END)`,
    };
  }
  if (def.type === "array") {
    const item = "$this";
    const inner = compile(def.element, table, [...path, "*"], item, next, defaults);
    const assertions = inner.assertions.length
      ? [`array::len(${value}[WHERE NOT (${inner.assertions.join(" AND ")})]) = 0`]
      : [];
    for (const check of def.checks ?? []) {
      const rule = check._zod.def;
      if (rule.when && rule.when !== lengthWhen)
        fail(table, path, rule.check, "Custom conditional length checks are not supported");
      if (
        rule.check === "min_length" &&
        "minimum" in rule &&
        Number.isSafeInteger(rule.minimum) &&
        Number(rule.minimum) >= 0
      )
        assertions.push(`array::len(${value}) >= ${rule.minimum}`);
      else if (
        rule.check === "max_length" &&
        "maximum" in rule &&
        Number.isSafeInteger(rule.maximum) &&
        Number(rule.maximum) >= 0
      )
        assertions.push(`array::len(${value}) <= ${rule.maximum}`);
      else if (
        rule.check === "length_equals" &&
        "length" in rule &&
        Number.isSafeInteger(rule.length) &&
        Number(rule.length) >= 0
      )
        assertions.push(`array::len(${value}) = ${rule.length}`);
      else fail(table, path, rule.check, "Unsupported array check");
    }
    return {
      path,
      type: `array<${inner.type}>`,
      references: inner.references,
      matches: `(IF type::is_array(${value}) THEN (array::len(${value}[WHERE NOT (${inner.matches})]) = 0 AND (${assertions.join(" AND ") || "true"})) ELSE false END)`,
      assertions: [...new Set(assertions)].sort(compare),
    };
  }
  if (def.type === "literal" || def.type === "enum" || def.type === "null") {
    if (def.checks?.length) fail(table, path, def.type, "Custom literal checks are not supported");
    const values =
      def.type === "literal"
        ? def.values
        : def.type === "enum"
          ? util.getEnumValues(def.entries)
          : [null];
    const literals = values.map((value) => {
      if (
        value === null ||
        typeof value === "boolean" ||
        (typeof value === "string" && !/[\p{Cs}]/u.test(value)) ||
        (typeof value === "number" && Number.isFinite(value))
      )
        return literal(value);
      return fail(
        table,
        path,
        def.type,
        "Expected a finite number, boolean, valid Unicode string, or null literal",
      );
    });
    if (!literals.length) fail(table, path, def.type, "Empty literal sets are not supported");
    return {
      path,
      type: [...new Set(literals)].sort(compare).join(" | "),
      assertions: [],
      matches: `${value} IN [${[...new Set(literals)].sort(compare).join(", ")}]`,
    };
  }
  if (def.type === "optional" || def.type === "nullable") {
    if (def.checks?.length) fail(table, path, def.type, "Custom wrapper checks are not supported");
    const inner = compile(def.innerType, table, path, value, next, defaults);
    if (Object.hasOwn(inner, "default"))
      fail(table, path, def.type, "Wrap the schema before applying a default");
    if (inner.dictionaryValue)
      fail(
        table,
        path,
        def.type,
        "Optional or nullable dictionaries are not supported by the target wildcard schema",
      );
    const empty = def.type === "optional" ? "NONE" : "NULL";
    return {
      path,
      type: def.type === "optional" ? `none | ${inner.type}` : `${inner.type} | null`,
      references: inner.references,
      matches: `(${value} = ${empty} OR ${inner.matches})`,
      assertions: inner.assertions.length
        ? [`(${value} = ${empty} OR (${inner.assertions.join(" AND ")}))`]
        : [],
    };
  }
  if (def.type === "number" && !def.coerce) {
    const checks = [...(def.checks?.map((check) => check._zod.def) ?? [])];
    if ("check" in def) checks.push(def as $ZodCheckDef);
    const integer = checks.some(
      (check) => check.check === "number_format" && "format" in check && check.format === "safeint",
    );
    const assertions = integer
      ? [`${value} >= -9007199254740991`, `${value} <= 9007199254740991`]
      : [`${value} >= -1.7976931348623157e308f`, `${value} <= 1.7976931348623157e308f`];
    for (const check of checks) {
      if (check.when) fail(table, path, check.check, "Conditional checks are not supported");
      if (check.check === "number_format" && "format" in check && check.format === "safeint")
        continue;
      if (
        (check.check === "greater_than" || check.check === "less_than") &&
        "value" in check &&
        typeof check.value === "number" &&
        Number.isFinite(check.value) &&
        "inclusive" in check &&
        typeof check.inclusive === "boolean"
      ) {
        const operator = check.check === "greater_than" ? ">" : "<";
        assertions.push(
          `${value} ${operator}${check.inclusive ? "=" : ""} ${literal(check.value)}`,
        );
      } else {
        fail(table, path, check.check, "Unsupported numeric check");
      }
    }
    return {
      path,
      type: integer ? "int" : "float",
      assertions: [...new Set(assertions)].sort(compare),
    };
  }
  if (def.type === "string" && !def.coerce) {
    const assertions: string[] = [];
    const length = `string::len(${value})`;
    const rules = (def.checks ?? []).map((check) => check._zod.def);
    if ("format" in def) rules.push(def as unknown as $ZodCheckDef);
    for (const rule of rules) {
      if (rule.when && rule.when !== lengthWhen)
        fail(table, path, rule.check, "Custom conditional string checks are not supported");
      if (
        rule.check === "min_length" &&
        "minimum" in rule &&
        Number.isSafeInteger(rule.minimum) &&
        Number(rule.minimum) >= 0
      ) {
        assertions.push(`${length} >= ${rule.minimum}`);
      } else if (
        rule.check === "max_length" &&
        "maximum" in rule &&
        Number.isSafeInteger(rule.maximum) &&
        Number(rule.maximum) >= 0
      ) {
        assertions.push(`${length} <= ${rule.maximum}`);
      } else if (
        rule.check === "length_equals" &&
        "length" in rule &&
        Number.isSafeInteger(rule.length) &&
        Number(rule.length) >= 0
      ) {
        assertions.push(`${length} = ${rule.length}`);
      } else if (
        rule.check === "string_format" &&
        "format" in rule &&
        ["regex", "email", "uuid"].includes(String(rule.format)) &&
        "pattern" in rule &&
        rule.pattern instanceof RegExp &&
        !rule.when
      ) {
        assertions.push(regexAssertion(rule.pattern, value, table, path));
      } else {
        fail(table, path, rule.check, "Unsupported string check");
      }
    }
    return { path, type: "string", assertions: [...new Set(assertions)].sort(compare) };
  }
  if (def.checks?.length) fail(table, path, def.type, "Checks are not supported yet");
  if (def.type === "boolean" && !def.coerce) {
    return { path, type: "bool", assertions: [] };
  }
  return fail(table, path, def.type, "Unsupported Zod construct");
}
