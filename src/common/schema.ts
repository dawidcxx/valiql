import { custom, type GenericSchema, type GenericSchemaAsync, type InferInput, type ObjectEntriesAsync } from "valibot";
import { isPlainObject, isRecord } from "./objects.js";

export type ResourceSchema = GenericSchema | GenericSchemaAsync;
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { readonly [key: string]: JsonValue };

/** Opaque JSON data, including nested arrays and objects. */
export function json(): GenericSchema<JsonValue> {
  return custom<JsonValue>(isJsonValue, "Expected a JSON value.");
}

export function isJsonSchema(schema: ResourceSchema): boolean {
  return schema.type === "custom" && "check" in schema && schema.check === isJsonValue;
}

function isJsonValue(input: unknown): input is JsonValue {
  const ancestors = new Set<object>();
  return visit(input);

  function visit(value: unknown): boolean {
    if (value === null || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (!Array.isArray(value) && !isPlainObject(value)) return false;
    if (ancestors.has(value) || Object.getOwnPropertySymbols(value).length) return false;
    ancestors.add(value);
    const valid = Array.isArray(value)
      ? !value.includes(undefined) && value.every(visit)
      : Object.values(value).every(visit);
    ancestors.delete(value);
    return valid;
  }
}

/**
 * When a path is a union, the argument must work for every possible schema.
 * Infer from function parameters to intersect the inputs, keeping any union
 * inside a single Valibot schema intact.
 */
type InputHandler<Schema> = Schema extends ResourceSchema ? (value: InferInput<Schema>) => void : never;
export type SharedInput<Schema> = InputHandler<Schema> extends (value: infer Input) => void ? Input : never;

export function isSchema(value: unknown): value is ResourceSchema {
  return isRecord(value) && value.kind === "schema" && typeof value.reference === "function";
}

function isEntries(value: unknown): value is ObjectEntriesAsync {
  return isRecord(value) && Object.values(value).every(isSchema);
}

/** A root pipeline can change the shape described by its input entries. */
export function objectEntries(schema: ResourceSchema): ObjectEntriesAsync | undefined {
  if ("pipe" in schema || !("entries" in schema)) return;
  if (isEntries(schema.entries)) return schema.entries;
}
