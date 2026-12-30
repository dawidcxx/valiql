import { getOwn } from "./objects.js";
import type { ResourceSchema } from "./schema.js";

// Valibot's generic schema erases type-specific properties. Keep the fields we
// inspect in one place, shared by graph validation and plain JSON decoding.
type SchemaNode = ResourceSchema & (
  | { type: "string" | "number" | "boolean" | "null" | "date" | "bigint" | "unknown" | "any" | "custom" }
  | { type: "literal"; literal: unknown }
  | { type: "picklist" | "enum"; options: readonly unknown[] }
  | { type: "nullable"; wrapped: ResourceSchema }
  | { type: "array"; item: ResourceSchema }
  | { type: "tuple"; items: readonly ResourceSchema[] }
  | { type: "object" | "strict_object" | "loose_object"; entries: Readonly<Record<string, ResourceSchema>> }
  | { type: "record" | "map"; key: ResourceSchema; value: ResourceSchema }
  | { type: "set"; value: ResourceSchema }
  | { type: "union" | "intersect"; options: readonly ResourceSchema[] }
  | { type: "variant"; key: string; options: readonly ResourceSchema[] }
);

type Step = ResourceSchema | { kind: "transformation" | "validation" | "metadata"; type: string };

export function pipeline(schema: ResourceSchema): readonly Step[] | undefined {
  if ("pipe" in schema && Array.isArray(schema.pipe)) return schema.pipe;
}

/** Read the declared representation only. Valibot still parses the original pipeline. */
export function outputOf(schema: ResourceSchema): SchemaNode {
  const steps = pipeline(schema);
  if (steps) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i]!;
      if (step.kind === "schema") return outputOf(step);
    }
  }
  return schema as SchemaNode;
}

export function literals(schema: ResourceSchema) {
  const node = outputOf(schema);
  if (node.type === "literal") return [node.literal];
  if (node.type === "picklist" || node.type === "enum") return node.options;
}

export function variantTag(option: ResourceSchema, key: string) {
  const node = outputOf(option);
  const entry = "entries" in node && getOwn(node.entries, key);
  const values = entry && literals(entry);
  if (values && values.length === 1) return values[0];
}

export function jsonKind(value: unknown) {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

/** Union branches must be distinguishable before any values have been decoded. */
export function jsonKinds(schema: ResourceSchema): string[] {
  const node = outputOf(schema);
  switch (node.type) {
    case "date": return ["string", "number"];
    case "bigint": return ["string"];
    case "literal": return [jsonKind(node.literal)];
    case "picklist": case "enum": return node.options.map(jsonKind);
    case "array": case "tuple": case "set": return ["array"];
    case "map": return ["array", "object"];
    case "record": case "object": case "strict_object": case "loose_object": case "variant": return ["object"];
    case "nullable": return ["null", ...jsonKinds(node.wrapped)];
    case "union": return node.options.flatMap(jsonKinds);
    case "intersect": {
      const kinds = node.options.map(jsonKinds);
      return kinds[0]?.filter(kind => kinds.every(set => set.includes(kind))) ?? [];
    }
    case "custom": case "any": case "unknown": return ["string", "number", "boolean", "null", "array", "object"];
    default: return [node.type];
  }
}
