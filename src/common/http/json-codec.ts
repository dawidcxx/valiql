import { isPlainObject } from "../objects.js";
import type { ResourceSchema } from "../schema.js";
import { jsonKind, jsonKinds, outputOf, variantTag } from "../schema-info.js";

/** Restore domain values before Valibot runs. Leave malformed values for the original schema to reject. */
export function decodeJson(value: unknown, schema: ResourceSchema): unknown {
  const node = outputOf(schema);
  switch (node.type) {
    case "date": {
      if (typeof value !== "string" && typeof value !== "number") return value;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? value : date;
    }
    case "bigint":
      return typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : value;
    case "nullable":
      return value === null ? null : decodeJson(value, node.wrapped);
    case "array":
      return Array.isArray(value) ? value.map(item => decodeJson(item, node.item)) : value;
    case "tuple":
      return Array.isArray(value) ? value.map((item, i) => {
        const entry = node.items[i];
        return entry ? decodeJson(item, entry) : item;
      }) : value;
    case "object": case "strict_object": case "loose_object": {
      if (!isPlainObject(value)) return value;
      const result = { ...value };
      for (const [key, entry] of Object.entries(node.entries)) {
        if (Object.hasOwn(value, key)) result[key] = decodeJson(value[key], entry);
      }
      return result;
    }
    case "record":
      return isPlainObject(value)
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeJson(item, node.value)]))
        : value;
    case "map": {
      const entries = isPlainObject(value) ? Object.entries(value) : value;
      if (!Array.isArray(entries) || !entries.every(item => Array.isArray(item) && item.length === 2)) return value;
      return new Map(entries.map(([key, item]) => [decodeJson(key, node.key), decodeJson(item, node.value)]));
    }
    case "set":
      return Array.isArray(value) ? new Set(value.map(item => decodeJson(item, node.value))) : value;
    case "union": {
      const kind = jsonKind(value);
      const option = node.options.find(candidate => jsonKinds(candidate).includes(kind));
      return option ? decodeJson(value, option) : value;
    }
    case "variant": {
      if (!isPlainObject(value) || !Object.hasOwn(value, node.key)) return value;
      const option = node.options.find(candidate => variantTag(candidate, node.key) === value[node.key]);
      return option ? decodeJson(value, option) : value;
    }
    case "intersect":
      return node.options.reduce<unknown>((current, option) => decodeJson(current, option), value);
    default:
      return value;
  }
}
