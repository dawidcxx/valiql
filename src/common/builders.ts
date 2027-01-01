import type { InferOutput } from "valibot";
import type {
  EdgeShape,
  GraphContract,
  RootGraph,
  ParentKey,
  RootContract,
  RootDefinition,
  RootField,
  RootKind,
  RootOptions,
  SingletonOptions,
} from "./contract.js";
import type { MutationOptions } from "./mutations.js";
import type { NodeDefinition, NodeGraph, NodeOptions, NodeQuery, QueryOptions, ReferenceOptions, VariantTag } from "./nodes.js";
import type { ResourceSchema } from "./schema.js";

// Keep literal option values for inference while rejecting misspelled keys.
type OptionsFor<Options, Allowed> = Options & {
  [Name in keyof Options]: Name extends keyof Allowed ? unknown : never;
};

export function node<const Schema extends ResourceSchema>(schema: Schema): { readonly kind: "node"; readonly schema: Schema };
export function node<
  const Schema extends ResourceSchema,
  const Options extends NodeOptions<string, InferOutput<Schema>, VariantTag<Schema>>,
>(schema: Schema, options: OptionsFor<Options, NodeOptions>): { readonly kind: "node"; readonly schema: Schema } & Options;
export function node(schema: ResourceSchema, options?: NodeOptions) {
  return { ...options, kind: "node", schema } as const;
}

type Ref<Kind extends string, Name extends string, Options> = { readonly kind: Kind; readonly node: Name } & NoInfer<Options>;

export function list<const Name extends string, const Options extends QueryOptions = {}>(
  name: Name, options?: OptionsFor<Options, QueryOptions>,
): Ref<"list", Name, Options>;
export function list(): { readonly kind: "list" };
export function list<const Schema extends ResourceSchema>(
  schema: Schema,
): RootField<"list", Schema>;
export function list<
  const Schema extends ResourceSchema,
  const Options extends RootOptions<string, InferOutput<Schema>> | undefined,
>(schema: Schema, options: OptionsFor<Options, RootOptions>): RootField<"list", Schema, Options>;
export function list(schema?: ResourceSchema | string, options?: RootOptions) {
  if (schema === undefined) {
    return { kind: "list" } as const;
  }
  return rootField("list", schema, options);
}

export function cursor<const Name extends string, const Options extends QueryOptions = {}>(
  name: Name, options?: OptionsFor<Options, QueryOptions>,
): Ref<"cursor", Name, Options>;
export function cursor<const Schema extends ResourceSchema>(
  schema: Schema,
): RootField<"cursor", Schema>;
export function cursor<
  const Schema extends ResourceSchema,
  const Options extends RootOptions<string, InferOutput<Schema>> | undefined,
>(schema: Schema, options: OptionsFor<Options, RootOptions>): RootField<"cursor", Schema, Options>;
export function cursor(schema: ResourceSchema | string, options?: RootOptions) {
  return rootField("cursor", schema, options);
}

export function single<const Name extends string, const Options extends ReferenceOptions = {}>(
  name: Name, options?: OptionsFor<Options, ReferenceOptions>,
): Ref<"single", Name, Options>;
export function single(): { readonly kind: "single" };
export function single<const Schema extends ResourceSchema>(
  schema: Schema,
): RootField<"single", Schema>;
export function single<
  const Schema extends ResourceSchema,
  const Options extends SingletonOptions<string, InferOutput<Schema>> | undefined,
>(schema: Schema, options: OptionsFor<Options, SingletonOptions>): RootField<"single", Schema, Options>;
export function single(schema?: ResourceSchema | string, options?: RootOptions) {
  if (schema === undefined) {
    return { kind: "single" } as const;
  }
  return rootField("single", schema, options);
}

export function singleNullable<const Name extends string, const Options extends ReferenceOptions = {}>(
  name: Name, options?: OptionsFor<Options, ReferenceOptions>,
): Ref<"singleNullable", Name, Options>;
export function singleNullable(): { readonly kind: "singleNullable" };
export function singleNullable<const Schema extends ResourceSchema>(
  schema: Schema,
): RootField<"singleNullable", Schema>;
export function singleNullable<
  const Schema extends ResourceSchema,
  const Options extends SingletonOptions<string, InferOutput<Schema>> | undefined,
>(schema: Schema, options: OptionsFor<Options, SingletonOptions>): RootField<"singleNullable", Schema, Options>;
export function singleNullable(schema?: ResourceSchema | string, options?: RootOptions) {
  if (schema === undefined) {
    return { kind: "singleNullable" } as const;
  }
  return rootField("singleNullable", schema, options);
}

export function page(): { readonly kind: "page" };
export function page<const Name extends string, const Options extends ReferenceOptions = {}>(
  name: Name, options?: OptionsFor<Options, ReferenceOptions>,
): Ref<"page", Name, Options>;
export function page(name?: string, options?: ReferenceOptions) {
  return name === undefined ? { kind: "page" } as const : { ...options, kind: "page", node: name } as const;
}

export function edge<const Target extends string>(target: Target): { readonly target: Target };
export function edge<const Target extends string, const Shape extends EdgeShape>(
  target: Target,
  shape: Shape,
): { readonly target: Target; readonly shape: Shape };
export function edge(target: string, shape?: EdgeShape) {
  return shape === undefined ? { target } : { target, shape };
}

function rootField<Kind extends RootKind>(
  kind: Kind,
  schema: ResourceSchema | string,
  options?: RootOptions,
) {
  return typeof schema === "string" ? { ...options, kind, node: schema } : { ...options, kind, schema };
}

export function mutation<const Options extends MutationOptions>(
  options: OptionsFor<Options, MutationOptions>,
): Options & { readonly kind: "mutation" } {
  return { ...options, kind: "mutation" } as const;
}

type KnownFields<Value> = Value extends unknown ? string extends keyof Value ? never : keyof Value : never;

type RequiredKey<Value, Edges> =
  keyof Edges extends never ? unknown :
  [Value] extends [{ id: ParentKey }] ? unknown :
  { readonly key: (parent: Value) => ParentKey };

/** Relationships add properties to a DTO and must leave its fields intact. */
type CheckEdges<Root extends { schema: ResourceSchema }, Value = InferOutput<Root["schema"]>> =
  Root extends { readonly edges: infer Edges }
    ? [Value] extends [Record<string, unknown>]
      ? RequiredKey<Value, Edges> & { readonly edges: Record<Extract<keyof Edges, KnownFields<Value>>, never> }
      : never
    : unknown;

type CheckedRoots<Roots extends RootContract> = {
  readonly [Name in keyof Roots]: RootDefinition<Extract<keyof Roots, string>> & CheckEdges<Roots[Name]>;
};

/** Defines a graph and checks its query edge targets and mutation namespaces. */
export function graph<const Definition extends NodeGraph>(
  definition: Definition & {
    readonly nodes: {
      [K in keyof Definition["nodes"]]: NodeDefinition<keyof Definition["nodes"] & string> & CheckEdges<Definition["nodes"][K]>;
    };
    readonly query: { [K in keyof Definition["query"]]: NodeQuery<keyof Definition["nodes"] & string> };
  } & Record<Exclude<keyof Definition, keyof NodeGraph>, never>,
): Definition;
export function graph<const Definition extends RootGraph>(
  definition: Definition &
    { readonly query?: CheckedRoots<NonNullable<Definition["query"]>> } &
    Record<Exclude<keyof Definition, keyof RootGraph>, never>,
): Definition;
export function graph<const Roots extends RootContract>(
  roots: Roots & CheckedRoots<Roots>,
): Roots;
export function graph(contract: GraphContract) {
  return contract;
}
