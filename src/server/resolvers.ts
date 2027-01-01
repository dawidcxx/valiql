import type { InferInput, InferOutput } from "valibot";
import type {
  ArgsSchema,
  ContractDefinition,
  EdgeDefinition,
  EdgeKind,
  EdgeTarget,
  GraphDefinition,
  GraphParts,
  ParentKey,
  RootContract,
  RootDefinition,
} from "../common/contract.js";
import { isMutation } from "../common/mutations.js";
import type { EdgeParent, NodeField, NodeGraph, NodeQueries, Nodes } from "../common/nodes.js";
import type { MutationDefinition, MutationResolverResult, MutationsOf, MutationTree } from "../common/mutations.js";
import { getOwn, isRecord } from "../common/objects.js";
import type { CursorArgs, EdgesOf, PageArgs, QueryResult, ReadKind } from "../common/query.js";
import type { ResourceSchema } from "../common/schema.js";
import type { Pagination } from "../common/selection.js";

type Awaitable<Value> = Value | PromiseLike<Value>;
type ResolverArgs<Kind extends ReadKind, Context, Root> = { readonly context: Context } &
  ([ArgsSchema<Root>] extends [never] ? {} : { readonly args: InferOutput<ArgsSchema<Root>> }) &
  (Kind extends "cursor" ? { readonly cursor: CursorArgs } :
    Kind extends "page" ? { readonly page: PageArgs } : {});

type RootResolver<Root extends RootDefinition, Context> = (
  args: ResolverArgs<Root["kind"], Context, Root>,
) => Awaitable<QueryResult<Root["kind"], InferInput<Root["schema"]>>>;

type Lookup<Root extends RootDefinition, Context> =
  Root extends { readonly byId: infer Key extends ResourceSchema }
    ? {
        byId: (
          id: InferOutput<Key>,
          args: { readonly context: Context },
        ) => Awaitable<InferInput<Root["schema"]> | null>;
      }
    : { readonly byId?: never };

type KeyOf<Root extends RootDefinition> =
  Root extends { readonly key: (parent: never) => infer Key } ? Key :
  InferOutput<Root["schema"]> extends { id: infer Id } ? Id : never;

// Edges see the full parsed parents. Their results are inputs to the target schema.
type EdgeResolver<Roots extends RootContract, Parent extends RootDefinition, Edge, Context> =
  Edge extends EdgeDefinition
    ? (
        parents: readonly EdgeParent<Parent["schema"], Edge>[],
        args: ResolverArgs<EdgeKind<Roots, Edge>, Context, EdgeTarget<Roots, Edge>>,
      ) => Awaitable<Map<KeyOf<Parent>, QueryResult<
        EdgeKind<Roots, Edge>,
        InferInput<EdgeTarget<Roots, Edge>["schema"]>
      >>>
    : never;

type Relationships<Roots extends RootContract, Root extends RootDefinition, Context> =
  keyof EdgesOf<Root> extends never
    ? { readonly edges?: never }
    : {
        readonly edges: {
          readonly [Name in keyof EdgesOf<Root>]: EdgeResolver<Roots, Root, EdgesOf<Root>[Name], Context>;
        };
      };

type QueryResolvers<Roots extends RootContract, Context> = {
  readonly [Name in keyof Roots]: {
    readonly root: RootResolver<Roots[Name], Context>;
  } & Lookup<Roots[Name], Context> & Relationships<Roots, Roots[Name], Context>;
};

type MutationResolver<Definition, Context> = Definition extends MutationDefinition
  ? (
      input: InferOutput<Definition["input"]>,
      args: { readonly context: Context },
    ) => Awaitable<MutationResolverResult<Definition>>
  : never;

type MutationResolvers<Tree extends MutationTree, Context> = {
  readonly [Name in keyof Tree]: Tree[Name] extends MutationDefinition
    ? MutationResolver<Tree[Name], Context>
    : { readonly [Leaf in keyof Tree[Name]]: MutationResolver<Tree[Name][Leaf], Context> };
};

type NodeResolvers<N extends Nodes, Context> = {
  readonly [Name in keyof N & string as keyof EdgesOf<NodeField<N, Name>> extends never ? never : Name]:
    Relationships<{}, NodeField<N, Name>, Context>["edges"];
};

type NodeImplementations<G extends NodeGraph, Context, Roots extends RootContract = NodeQueries<G>> = {
  readonly query: {
    readonly [K in keyof Roots]: Roots[K] extends { readonly byId: ResourceSchema }
      ? { readonly root: RootResolver<Roots[K], Context> } & Lookup<Roots[K], Context>
      : RootResolver<Roots[K], Context>;
  };
} & (keyof NodeResolvers<G["nodes"], Context> extends never
  ? { readonly nodes?: never }
  : { readonly nodes: NodeResolvers<G["nodes"], Context> });

type GroupedResolvers<Contract extends GraphDefinition, Context> =
  (Contract extends NodeGraph ? NodeImplementations<Contract, Context> :
    Contract extends { readonly query: infer Roots extends RootContract }
    ? { readonly query: QueryResolvers<Roots, Context> }
    : { readonly query?: never }) &
  (keyof MutationsOf<Contract> extends never
    ? { readonly mutation?: never }
    : { readonly mutation: MutationResolvers<MutationsOf<Contract>, Context> });

export type Backend<Contract extends ContractDefinition, Context = undefined> =
  Contract extends RootContract ? QueryResolvers<Contract, Context> :
  Contract extends GraphDefinition ? GroupedResolvers<Contract, Context> :
  never;

// Dynamic dispatch begins here. Resolve the names once, when the backend is built.
type RuntimeArgs = Pagination & { context: unknown };
type BatchResolver = (parents: readonly unknown[], args: RuntimeArgs) => unknown;
type BoundQuery = {
  root: (args: RuntimeArgs) => unknown;
  byId: ((id: unknown, args: { context: unknown }) => unknown) | undefined;
};
type BoundNode = {
  key: (parent: Record<string, unknown>) => ParentKey;
  edges: ReadonlyMap<string, BatchResolver>;
};

export type BoundRoots = {
  queries: ReadonlyMap<string, BoundQuery>;
  nodes: ReadonlyMap<string, BoundNode>;
};
export type BoundMutation = {
  definition: MutationDefinition;
  resolve: (input: unknown, args: { context: unknown }) => unknown;
};

function property(value: unknown, name: string) {
  return isRecord(value) ? getOwn(value, name) : undefined;
}

function requireResolver(value: unknown, description: string): (...args: unknown[]) => unknown {
  if (typeof value !== "function") throw new TypeError(`Missing ${description}.`);
  return (...args) => value(...args);
}

function bindKey(name: string, selector: unknown): BoundNode["key"] {
  const select = selector === undefined
    ? (parent: Record<string, unknown>) => parent.id
    : requireResolver(selector, `key function for "${name}"`);
  return parent => {
    const value = select(parent);
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
      throw new TypeError(`Expected a string, number or bigint parent key for "${name}".`);
    }
    return value;
  };
}

export function bindResolvers({ grouped, roots, nodes, mutations }: GraphParts, resolvers: unknown) {
  const queries = grouped ? property(resolvers, "query") : resolvers;
  const bound = new Map<string, BoundQuery>();
  const boundNodes = new Map<string, BoundNode>();

  for (const [name, root] of Object.entries(roots)) {
    const implementation = property(queries, name);
    const resolve = requireResolver(nodes && !root.byId ? implementation : property(implementation, "root"),
      `root resolver "${name}"`);
    const byId = root.byId === undefined
      ? undefined
      : requireResolver(property(implementation, "byId"), `byId resolver "${name}"`);

    bound.set(name, { root: resolve, byId });
  }

  const nodeResolvers = property(resolvers, "nodes");
  for (const [name, root] of Object.entries(nodes ?? roots)) {
    const relationships = nodes ? property(nodeResolvers, name) : property(property(queries, name), "edges");
    const edges = new Map<string, BatchResolver>();
    for (const key of Object.keys(root.edges ?? {})) {
      const batch = requireResolver(property(relationships, key), `edge resolver "${name}.${key}"`);
      edges.set(key, batch);
    }
    boundNodes.set(name, { edges, key: bindKey(name, root.key) });
  }

  const writes = bindMutations(mutations, property(resolvers, "mutation"));
  return { reads: { queries: bound, nodes: boundNodes }, mutations: writes };
}

function bindMutations(tree: MutationTree, implementations: unknown) {
  const mutations = new Map<string, BoundMutation>();

  function bind(path: string[], definition: MutationDefinition, implementation: unknown) {
    const resolve = requireResolver(implementation, `mutation resolver "${path.join(".")}"`);
    mutations.set(JSON.stringify(path), { definition, resolve });
  }

  for (const [name, node] of Object.entries(tree)) {
    const implementation = property(implementations, name);
    if (isMutation(node)) {
      bind([name], node, implementation);
      continue;
    }
    for (const [leaf, definition] of Object.entries(node)) {
      bind([name, leaf], definition, property(implementation, leaf));
    }
  }
  return mutations;
}
