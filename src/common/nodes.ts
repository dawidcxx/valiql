import type { InferOutput, ObjectEntriesAsync } from "valibot";
import type { EdgeDefinition, ParentKey, RootContract, RootDefinition, RootKind } from "./contract.js";
import type { MutationTree } from "./mutations.js";
import { getOwn, isPlainObject } from "./objects.js";
import { isSchema, objectEntries, type ResourceSchema } from "./schema.js";
import { outputOf, variantTag } from "./schema-info.js";

type Tag = string | number | boolean | null;
export type VariantTag<S extends ResourceSchema> =
  S extends { type: "variant"; key: infer K extends keyof InferOutput<S> }
    ? InferOutput<S>[K] & Tag : never;
export type ReferenceOptions = { readonly args?: ObjectEntriesAsync; readonly on?: Tag };
export type QueryOptions = ReferenceOptions & { readonly byId?: ResourceSchema };
export type Reference<Name extends string = string> = ReferenceOptions & {
  readonly node: Name;
  readonly kind: RootKind | "page";
};
type OnVariant<Value> = { readonly on?: never } | (Value extends Tag ? { readonly on: Value } : never);
export type NodeOptions<Name extends string = string, Parent = never, On = Tag> = {
  readonly key?: (parent: Parent) => ParentKey;
  readonly edges?: Readonly<Record<string, Reference<Name> & { readonly byId?: never } & OnVariant<On>>>;
};
export type NodeDefinition<Name extends string = string> = NodeOptions<Name> & {
  readonly kind: "node";
  readonly schema: ResourceSchema;
};
export type Nodes = Readonly<Record<string, NodeDefinition>>;
export type NodeQuery<Name extends string = string> = Reference<Name> & { readonly on?: never } & (
  | { readonly kind: "cursor" | "list"; readonly byId?: ResourceSchema }
  | { readonly kind: "single" | "singleNullable"; readonly byId?: never }
);
export type NodeGraph = {
  readonly nodes: Nodes;
  readonly query: Readonly<Record<string, NodeQuery>>;
  readonly mutation?: MutationTree;
};

// Keep references lazy in types so cyclic nodes expand only along selected paths.
type LinkedEdges<N extends Nodes, Fields> = {
  [K in keyof Fields]: Fields[K] extends Reference ? {
    readonly kind: Fields[K]["kind"];
    readonly linked: NodeField<N, Fields[K]["node"]> &
      (Fields[K] extends { readonly args: infer Args } ? { readonly args: Args } : {});
  } & Pick<Fields[K], Extract<"on", keyof Fields[K]>> : never;
};

export type EdgeParent<S extends ResourceSchema, Edge> =
  Edge extends { readonly on: infer Value }
    ? S extends { key: infer Key extends string } ? Extract<InferOutput<S>, Record<Key, Value>> : never
    : InferOutput<S>;

export type NodeField<N extends Nodes, Name extends string> = {
  readonly kind: "single";
  readonly schema: N[Name]["schema"];
  readonly edges: LinkedEdges<N, NonNullable<N[Name]["edges"]>>;
} & (N[Name] extends { readonly key: infer Key } ? { readonly key: Key } : {});

type QueryField<N extends Nodes, Q> = Q extends NodeQuery ? Q & {
  readonly schema: N[Q["node"]]["schema"];
  readonly edges: NodeField<N, Q["node"]>["edges"];
} : never;

export type NodeQueries<G extends NodeGraph> = {
  [K in keyof G["query"]]: QueryField<G["nodes"], G["query"][K]>;
};

export function checkArgs(name: string, args: unknown): asserts args is ObjectEntriesAsync | undefined {
  if (args === undefined) return;
  if (!isPlainObject(args)) throw new TypeError(`Expected an argument map for "${name}".`);
  for (const [key, schema] of Object.entries(args)) {
    if (!/^[a-zA-Z_][\w-]*$/.test(key) || key in Object.prototype ||
      ["fields", "include", "limit", "after", "offset"].includes(key) || !isSchema(schema)) {
      throw new TypeError(`Invalid or reserved argument "${name}.${key}".`);
    }
  }
}

export function checkEdgeNames(name: string, schema: ResourceSchema, key: unknown, edges: object) {
  const fields = objectEntries(schema);
  if (!fields) return;
  if (!key && !Object.hasOwn(fields, "id") && Object.keys(edges).length) {
    throw new TypeError(`"${name}" needs an id field or a key function for its edges.`);
  }
  for (const edge of Object.keys(edges)) {
    if (getOwn(fields, edge)) throw new TypeError(`Edge "${name}.${edge}" conflicts with a DTO field.`);
  }
}

/** Link private nodes separately from public routes. Allocate edge maps first for cycles. */
export function linkNodes(nodes: unknown, query: unknown) {
  if (!isPlainObject(nodes) || !isPlainObject(query)) throw new TypeError("Expected nodes and query maps.");
  const definitions: Record<string, RootDefinition> = Object.create(null);
  const relationships = [];
  for (const [name, node] of Object.entries(nodes)) {
    if (!isPlainObject(node) || node.kind !== "node" || !isSchema(node.schema) ||
      Object.keys(node).some(key => !["kind", "schema", "key", "edges"].includes(key)) ||
      (node.key !== undefined && typeof node.key !== "function") ||
      (node.edges !== undefined && !isPlainObject(node.edges))) {
      throw new TypeError(`Invalid node "${name}".`);
    }
    const edges: Record<string, EdgeDefinition> = Object.create(null);
    definitions[name] = { ...node, nodeName: name, kind: "single", schema: node.schema, edges };
    if (node.edges) {
      checkEdgeNames(name, node.schema, node.key, node.edges);
      relationships.push({ name, edges, references: node.edges });
    }
  }

  function resolve(path: string, value: unknown, isQuery: boolean) {
    if (!isPlainObject(value) || typeof value.node !== "string" ||
        Object.keys(value).some(key => !["kind", "node", "byId", "args"].includes(key) && (isQuery || key !== "on"))) {
      throw new TypeError(`Expected a node reference at "${path}".`);
    }
    const definition = definitions[value.node];
    if (!definition) throw new TypeError(`Unknown node "${value.node}" at "${path}".`);
    const { kind, byId, args } = value;
    if (kind !== "list" && kind !== "cursor" && kind !== "single" && kind !== "singleNullable" &&
        (isQuery || kind !== "page")) throw new TypeError(`Invalid shape at "${path}".`);
    if (byId !== undefined && (!isQuery || (kind !== "list" && kind !== "cursor") || !isSchema(byId))) {
      throw new TypeError(`Invalid byId lookup at "${path}".`);
    }
    checkArgs(path, args);
    return { definition, kind, byId, args, on: value.on } as const;
  }

  for (const { name, edges, references } of relationships) {
    for (const [key, ref] of Object.entries(references)) {
      const { definition, kind, args, on } = resolve(`${name}.${key}`, ref, false);
      const linked = args ? { ...definition, args } : definition;
      if (on === undefined) {
        edges[key] = { kind, linked };
        continue;
      }
      const parent = outputOf(definitions[name]!.schema);
      if (parent.type !== "variant" || !parent.options.some(option => variantTag(option, parent.key) === on)) {
        throw new TypeError(`Unknown parent variant for edge "${name}.${key}".`);
      }
      edges[key] = { kind, linked, matches: row => row[parent.key] === on };
    }
  }
  const roots: RootContract = Object.fromEntries(Object.entries(query).map(([name, ref]) => {
    const { definition, kind, args, byId } = resolve(name, ref, true);
    return [name, { ...definition, kind, ...(args && { args }), ...(byId && { byId }) } as RootDefinition];
  }));
  return { roots, nodes: definitions };
}
