import type { ObjectEntriesAsync, ObjectSchemaAsync } from "valibot";
import { checkMutationTree, type MutationTree } from "./mutations.js";
import { checkArgs, checkEdgeNames, linkNodes, type NodeGraph, type NodeQueries } from "./nodes.js";
import { getOwn, isPlainObject, isRecord } from "./objects.js";
import { isSchema, type ResourceSchema } from "./schema.js";
import { validateContractSchemas } from "./validate.js";

export type GraphContract = Readonly<Record<string, unknown>>;
export type RootKind = "list" | "cursor" | "single" | "singleNullable";

export type EdgeShape = {
  readonly kind: "list" | "page" | "single" | "singleNullable";
  readonly schema?: never;
};

/** Inline fields have no independent resolver namespace or lookup route. */
type TerminalEdge = {
  [Kind in RootKind]: {
    readonly kind: Kind;
    readonly schema: ResourceSchema;
    readonly args?: ObjectEntriesAsync;
    readonly edges?: never;
    readonly byId?: never;
    readonly key?: never;
  };
}[RootKind];

interface LinkedEdge {
  readonly matches?: (parent: Record<string, unknown>) => boolean;
  readonly linked: RootDefinition;
  readonly kind: RootKind | "page";
}

export type EdgeDefinition<Target extends string = string> = TerminalEdge | LinkedEdge | {
  readonly target: Target;
  readonly shape?: EdgeShape;
};

export type EdgeTarget<Roots extends RootContract, Edge extends EdgeDefinition> =
  Edge extends LinkedEdge ? Edge["linked"] :
  Edge extends { readonly target: infer Name extends string } ? Roots[Name] : Edge;

export type EdgeKind<Roots extends RootContract, Edge extends EdgeDefinition> =
  Edge extends LinkedEdge ? Edge["kind"] :
  Edge extends { readonly shape: EdgeShape }
    ? Edge["shape"]["kind"]
    : EdgeTarget<Roots, Edge>["kind"];

export type ParentKey = string | number | bigint;

export type RootOptions<Target extends string = string, Parent = never> = {
  readonly key?: (parent: Parent) => ParentKey;
  readonly args?: ObjectEntriesAsync;
  readonly edges?: Readonly<Record<string, EdgeDefinition<Target>>>;
  readonly byId?: ResourceSchema;
};

export type ArgsSchema<Root> = Root extends { readonly args: infer Entries extends ObjectEntriesAsync }
  ? ObjectSchemaAsync<Entries, undefined>
  : never;

export type SingletonOptions<Target extends string = string, Parent = never> =
  RootOptions<Target, Parent> & { readonly byId?: never };

export type RootField<
  Kind extends RootKind,
  Schema extends ResourceSchema,
  Options extends RootOptions | undefined = undefined,
> = {
  readonly kind: Kind;
  readonly schema: Schema;
  readonly nodeName?: string;
} & (Options extends RootOptions ? Omit<Options, "kind" | "schema"> : {});

export type RootDefinition<Target extends string = string> =
  | RootField<"list" | "cursor", ResourceSchema, RootOptions<Target>>
  | RootField<"single" | "singleNullable", ResourceSchema, SingletonOptions<Target>>;

export type RootContract = Readonly<Record<string, RootDefinition>>;

export type RootGraph = {
  readonly query?: RootContract;
  readonly mutation?: MutationTree;
};

export type GraphDefinition = RootGraph | NodeGraph;
export type ContractDefinition = RootContract | GraphDefinition;

export type QueryRootsOf<Contract> =
  Contract extends RootContract ? Contract :
  Contract extends NodeGraph ? NodeQueries<Contract> :
  Contract extends { readonly query: infer Roots extends RootContract } ? Roots :
  {};

export type GraphValidationOptions = {
  /** Check domain schemas at setup. Enabled by default only in implement(). */
  readonly validate?: boolean;
};

export type GraphParts = {
  grouped: boolean;
  nodes?: RootContract;
  roots: RootContract;
  mutations: MutationTree;
};

/** Validate a graph and its schemas. Recommended on the backend only. */
export function validateGraph<const Contract extends GraphContract>(contract: Contract): Contract {
  describeGraph(contract, true);
  return contract;
}

export function describeGraph(contract: GraphContract, validate = false): GraphParts {
  const parts = resolveGraph(contract);
  if (validate) validateContractSchemas(parts);
  return parts;
}

/** A flat graph can itself have roots named "query" and "mutation". */
function resolveGraph(contract: GraphContract): GraphParts {
  if (isRootContract(contract)) {
    checkRoots(contract);
    return { grouped: false, roots: contract, mutations: {} };
  }

  const { query: roots = {}, mutation: mutations = {} } = contract;
  checkMutationTree(mutations);
  if (Object.hasOwn(contract, "nodes")) {
    if (Object.keys(contract).some(key => !["nodes", "query", "mutation"].includes(key))) {
      throw new TypeError("Expected nodes, query and mutation groups.");
    }
    return { grouped: true, mutations, ...linkNodes(contract.nodes, contract.query) };
  }
  if (!isRootContract(roots) || Object.keys(contract).some(key => key !== "query" && key !== "mutation")) {
    throw new TypeError("Expected query roots or a graph with query and mutation groups.");
  }
  checkRoots(roots);
  return { grouped: true, roots, mutations };
}

export function resolveEdge(roots: RootContract, edge: EdgeDefinition) {
  if ("linked" in edge) return { definition: edge.linked, kind: edge.kind };
  if ("target" in edge) {
    const definition = getOwn(roots, edge.target);
    if (!definition) throw new TypeError(`Unknown edge target "${edge.target}".`);
    return { definition, kind: edge.shape?.kind ?? definition.kind };
  }
  return { definition: edge, kind: edge.kind };
}

function isField(root: unknown): root is RootDefinition {
  if (!isRecord(root) || !isSchema(root.schema)) return false;
  return root.kind === "list" || root.kind === "cursor"
    || root.kind === "single" || root.kind === "singleNullable";
}

function isRootContract(value: unknown): value is RootContract {
  return isPlainObject(value) && Object.values(value).every(isField);
}

function checkRoots(roots: RootContract) {
  for (const [name, root] of Object.entries(roots)) {
    checkArgs(name, root.args);
    if (root.byId !== undefined) {
      if (root.kind !== "list" && root.kind !== "cursor") {
        throw new TypeError(`Only collection roots can declare a byId lookup: "${name}".`);
      }
      if (!isSchema(root.byId)) throw new TypeError(`Expected a byId schema for "${name}".`);
    }

    if (root.key !== undefined && typeof root.key !== "function") {
      throw new TypeError(`Expected a key function for "${name}".`);
    }
    if (root.edges === undefined) continue;
    if (!isPlainObject(root.edges)) throw new TypeError(`Expected an edge map for "${name}".`);
    checkEdgeNames(name, root.schema, root.key, root.edges);
    for (const [key, edge] of Object.entries(root.edges)) {
      if (isField(edge)) {
        if (edge.edges !== undefined || edge.byId !== undefined || edge.key !== undefined || "target" in edge) {
          throw new TypeError(`Terminal edge "${name}.${key}" only supports args.`);
        }
        checkArgs(`${name}.${key}`, edge.args);
        continue;
      }
      if (!isRecord(edge) || !("target" in edge) || typeof edge.target !== "string"
        || (edge.shape !== undefined && !isEdgeShape(edge.shape))) {
        throw new TypeError(`Invalid edge "${name}.${key}".`);
      }
      if (!Object.hasOwn(roots, edge.target)) {
        throw new TypeError(`Edge "${name}.${key}" targets unknown root field "${edge.target}".`);
      }
    }
  }
}

function isEdgeShape(value: unknown): value is EdgeShape {
  if (!isRecord(value) || "schema" in value) return false;
  return value.kind === "single" || value.kind === "singleNullable"
    || value.kind === "page" || value.kind === "list";
}
