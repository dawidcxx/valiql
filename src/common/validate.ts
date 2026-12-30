import { string } from "valibot";
import type { GraphParts, RootDefinition } from "./contract.js";
import { isMutation, type MutationDefinition } from "./mutations.js";
import { getOwn } from "./objects.js";
import { isJsonSchema, isSchema, type ResourceSchema } from "./schema.js";
import { jsonKinds, literals, outputOf, pipeline, variantTag } from "./schema-info.js";

/** Linked edges can form cycles. Visit each declaration directly, without following references. */
export function validateContractSchemas({ roots, nodes, mutations }: GraphParts) {
  function args(path: string, entries: RootDefinition["args"]) {
    for (const [key, schema] of Object.entries(entries ?? {})) check(schema, `${path}.args.${key}`);
  }

  for (const [name, root] of Object.entries(roots)) {
    if (root.byId) check(root.byId, `${name}.byId`);
    args(name, root.args);
  }
  for (const [name, node] of Object.entries(nodes ?? roots)) {
    const path = nodes ? `nodes.${name}` : name;
    check(node.schema, `${path}.schema`);
    for (const [key, edge] of Object.entries(node.edges ?? {})) {
      if ("target" in edge) continue;
      const edgePath = `${path}.edges.${key}`;
      if ("schema" in edge) check(edge.schema, `${edgePath}.schema`);
      args(edgePath, "linked" in edge ? edge.linked.args : edge.args);
    }
  }

  function mutation(path: string, definition: MutationDefinition) {
    check(definition.input, `mutation.${path}.input`);
    check(definition.output, `mutation.${path}.output`);
  }
  for (const [name, entry] of Object.entries(mutations)) {
    if (isMutation(entry)) mutation(name, entry);
    else for (const [key, definition] of Object.entries(entry)) mutation(`${name}.${key}`, definition);
  }
}

function check(schema: ResourceSchema, path: string, inputOnly = false): void {
  if (!isSchema(schema)) throw new TypeError(`Expected a schema at ${path}.`);
  if ("fallback" in schema) throw new TypeError(`Schema at ${path} uses fallback().`);
  if ("default" in schema && schema.default !== undefined) throw new TypeError(`Schema at ${path} uses a default value.`);

  const steps = pipeline(schema);
  if (steps) {
    const inputs: ResourceSchema[] = [];
    let output: ResourceSchema | undefined;
    let transformed = false;
    for (const step of steps) {
      if (step.kind === "schema") {
        if (!transformed) inputs.push(step);
        output = step;
      } else if (step.kind === "transformation" && !["brand", "flavor", "readonly"].includes(step.type)) {
        transformed = true;
        output = undefined;
      }
    }
    if (!output) {
      throw new TypeError(`Schema transform at ${path} must be followed by an explicit output schema.`);
    }
    for (const step of steps) {
      if (step.kind === "schema") check(step, path, inputOnly || step !== output);
    }
    if (transformed && !inputs.every(input => encloses(input, output))) {
      throw new TypeError(`Schema transform at ${path} must have an input schema that accepts its output.`);
    }
    return;
  }

  const node = outputOf(schema);
  const child = (entry: ResourceSchema, key: string | number) => check(entry, `${path}.${key}`, inputOnly);
  switch (node.type) {
    case "string": case "number": case "boolean": case "null": case "date": case "bigint": return;
    case "unknown": case "any":
      if (inputOnly) return;
      break;
    case "custom":
      if (isJsonSchema(node)) return;
      break;
    case "literal": case "picklist": case "enum":
      if (!literals(node)!.every(isJsonScalar)) throw new TypeError(`Non-JSON literal at ${path}.`);
      return;
    case "nullable": return child(node.wrapped, "wrapped");
    case "array": return child(node.item, "item");
    case "tuple": return node.items.forEach(child);
    case "object": case "strict_object": case "loose_object":
      for (const [key, entry] of Object.entries(node.entries)) child(entry, key);
      return;
    case "map": case "record":
      child(node.key, "key");
      if (node.type === "record" && !encloses(string(), node.key)) {
        throw new TypeError(`Record keys at ${path} must be strings.`);
      }
      return child(node.value, "value");
    case "set": return child(node.value, "value");
    case "union": case "variant": case "intersect":
      if (!node.options.length) throw new TypeError(`Empty ${node.type} at ${path}.`);
      node.options.forEach(child);
      if (node.type === "variant") checkTags(node.options, node.key, path);
      if (node.type === "union" && !inputOnly) {
        for (const [i, option] of node.options.entries()) {
          if (node.options.slice(0, i).some(other => overlaps(option, other))) {
            throw new TypeError(`Ambiguous union at ${path}. Use a tagged variant or disjoint JSON types.`);
          }
        }
      }
      return;
  }
  throw new TypeError(`Schema at ${path} uses unsupported ${schema.type}().`);
}

function isJsonScalar(value: unknown) {
  return value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
}

function checkTags(options: readonly ResourceSchema[], key: string, path: string) {
  const tags = new Set<unknown>();
  for (const option of options) {
    const tag = variantTag(option, key);
    if (tag === undefined) throw new TypeError(`Variant discriminator "${key}" at ${path} must be a literal.`);
    if (tags.has(tag)) throw new TypeError(`Duplicate variant discriminator at ${path}.`);
    tags.add(tag);
  }
}

function overlaps(left: ResourceSchema, right: ResourceSchema): boolean {
  const a = outputOf(left);
  const b = outputOf(right);
  if (a.type === "union") return a.options.some(option => overlaps(option, b));
  if (b.type === "union") return b.options.some(option => overlaps(a, option));
  const x = literals(a);
  const y = literals(b);
  if (x && y) return x.some(value => y.includes(value));
  const kinds = jsonKinds(b);
  return jsonKinds(a).some(kind => kinds.includes(kind));
}

/** Check structural compatibility. Value constraints and idempotence remain the author's responsibility. */
function encloses(input: ResourceSchema, output: ResourceSchema): boolean {
  const a = outputOf(input);
  const b = outputOf(output);
  if (a.type === "unknown" || a.type === "any") return true;
  if (isJsonSchema(a)) return jsonCompatible(b);
  if (b.type === "union" || b.type === "variant") return b.options.every(option => encloses(a, option));
  if (a.type === "union" || a.type === "variant") return a.options.some(option => encloses(option, b));
  if (a.type === "nullable") {
    return b.type === "null" || encloses(a.wrapped, b.type === "nullable" ? b.wrapped : b);
  }
  const values = literals(b);
  if (values) {
    const allowed = literals(a);
    return values.every(value => allowed ? allowed.includes(value) : a.type === (value === null ? "null" : typeof value));
  }
  switch (a.type) {
    case "array": return b.type === "array" && encloses(a.item, b.item);
    case "tuple":
      return b.type === "tuple" && a.items.length === b.items.length &&
        a.items.every((item, index) => encloses(item, b.items[index]!));
    case "object": case "strict_object": case "loose_object":
      if (!("entries" in b)) return false;
      if (a.type === "strict_object" && Object.keys(a.entries).length !== Object.keys(b.entries).length) return false;
      return Object.entries(a.entries).every(([key, field]) => {
        const other = getOwn(b.entries, key);
        return other && encloses(field, other);
      });
    case "map": case "record":
      return a.type === b.type && encloses(a.key, b.key) && encloses(a.value, b.value);
    case "set": return b.type === "set" && encloses(a.value, b.value);
    case "intersect": return a.options.every(option => encloses(option, b));
    default: return a.type === b.type;
  }
}

function jsonCompatible(schema: ResourceSchema): boolean {
  const node = outputOf(schema);
  switch (node.type) {
    case "date": case "bigint": case "map": case "set": return false;
    case "nullable": return jsonCompatible(node.wrapped);
    case "array": return jsonCompatible(node.item);
    case "tuple": return node.items.every(jsonCompatible);
    case "record": return jsonCompatible(node.value);
    case "object": case "strict_object": case "loose_object": return Object.values(node.entries).every(jsonCompatible);
    case "union": case "variant": case "intersect": return node.options.every(jsonCompatible);
    default: return true;
  }
}
