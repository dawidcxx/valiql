import { parseAsync, type InferInput } from "valibot";
import { describeGraph } from "../common/contract.js";
import type { ContractDefinition, GraphContract, GraphDefinition, GraphValidationOptions, QueryRootsOf } from "../common/contract.js";
import { NotFoundError } from "../common/errors.js";
import { isMutation } from "../common/mutations.js";
import type {
  MutationDefinition,
  MutationInput,
  MutationOutput,
  MutationPath,
  MutationsOf,
  MutationTree,
} from "../common/mutations.js";
import type { ImplementedBackend, RuntimeBackend } from "../server/backend.js";
import { httpRequest, type HttpClientOptions } from "./http.js";
import { selectionParams } from "./http-selection.js";
import { bindQueries, planHttpRead, QueryDecoder, type QueryClient } from "./queries.js";

type MutationCall<Definition extends MutationDefinition> = (
  input: InferInput<Definition["input"]>,
) => Promise<MutationOutput<Definition>>;

type MutationClient<Tree extends MutationTree> = {
  readonly [Name in keyof Tree]: Tree[Name] extends MutationDefinition
  ? MutationCall<Tree[Name]>
  : {
    readonly [Leaf in keyof Tree[Name]]: MutationCall<Extract<Tree[Name][Leaf], MutationDefinition>>;
  };
};

export type MutationTransport<Contract extends GraphDefinition> = <
  const Path extends MutationPath<MutationsOf<Contract>>,
>(
  path: Path,
  input: MutationInput<MutationsOf<Contract>, NoInfer<Path>>,
) => Promise<unknown>;

export type Client<Contract extends GraphContract> = {
  readonly contract: Contract;
  readonly mutation: MutationClient<MutationsOf<Contract>>;
};

export type LocalClient<Contract extends GraphContract> = Client<Contract> & {
  readonly query: QueryClient<QueryRootsOf<Contract>, unknown>;
};

export type HttpClient<Contract extends GraphContract> = Client<Contract> & {
  readonly query: QueryClient<QueryRootsOf<Contract>>;
};

type RuntimeTransport = GraphValidationOptions & {
  executeMutation(path: readonly string[], input: unknown): Promise<unknown>;
};

type MutationBackend = Pick<RuntimeBackend, "contract" | "executeMutation">;

/** In-process reads and writes use the backend's already parsed results. */
export function createLocalClient<const Contract extends ContractDefinition, Context>(
  backend: ImplementedBackend<Contract, Context>,
  ...args: undefined extends Context ? [context?: NoInfer<Context>] : [context: NoInfer<Context>]
): LocalClient<Contract>;
export function createLocalClient<const Contract extends GraphDefinition>(
  backend: Pick<ImplementedBackend<Contract, undefined>, "contract" | "executeMutation">,
): Client<Contract>;
export function createLocalClient(
  backend: RuntimeBackend | MutationBackend,
  context?: unknown,
): { contract: GraphContract; mutation: unknown; query?: unknown } {
  const { contract } = backend;
  const { roots, mutations } = describeGraph(contract);
  const mutation = bindMutations(mutations, (path, input) => backend.executeMutation(path, input, context));
  if (!("executeQuery" in backend && "executeById" in backend)) return { contract, mutation };

  const query = bindQueries<unknown>(roots, async (path, selection) => {
    if (path.length === 1) return backend.executeQuery(path[0], selection, context);
    const item = await backend.executeById(path[0], path[1], selection, context);
    if (item === null) throw new NotFoundError();
    return item;
  });
  return { contract, mutation, query };
}

export function createClient<const Contract extends GraphContract>(
  contract: Contract,
): { contract: Contract };
export function createClient<const Contract extends GraphDefinition>(
  contract: Contract,
  options: GraphValidationOptions & { executeMutation: MutationTransport<NoInfer<Contract>> },
): Client<Contract>;
export function createClient<const Contract extends ContractDefinition>(
  contract: Contract,
  options: HttpClientOptions,
): HttpClient<Contract>;
export function createClient(
  contract: GraphContract,
  options?: RuntimeTransport | HttpClientOptions,
): { contract: GraphContract; query?: unknown; mutation?: unknown } {
  if (!options) return { contract };
  const { roots, mutations } = describeGraph(contract, options.validate);

  if ("executeMutation" in options) {
    const mutation = bindMutations(mutations, async (path, input, definition) => {
      const result = await options.executeMutation(path, input);
      return parseAsync(definition.output, result);
    });
    return { contract, mutation };
  }

  const request = httpRequest(options);
  const query = bindQueries(roots, async (path, selection) => {
    const plan = planHttpRead(roots, path, selection);
    const params = selectionParams(plan);
    return request(path, { method: "GET", params }, (body, parse) => new QueryDecoder(plan, parse).decode(body));
  });
  const mutation = bindMutations(mutations, (path, input, definition) => {
    return request(["mutations", ...path], { method: "POST", input }, (body, parse) => parse(definition.output, body));
  });
  return { contract, query, mutation };
}

type CallMutation = (path: string[], input: unknown, definition: MutationDefinition) => Promise<unknown>;

function bindMutations(tree: MutationTree, execute: CallMutation) {
  const operations = new Map<string, unknown>();
  for (const [name, entry] of Object.entries(tree)) {
    if (isMutation(entry)) {
      operations.set(name, (input: unknown) => execute([name], input, entry));
      continue;
    }

    const group = new Map<string, (input: unknown) => Promise<unknown>>();
    for (const [leaf, definition] of Object.entries(entry)) {
      group.set(leaf, input => execute([name, leaf], input, definition));
    }
    operations.set(name, Object.fromEntries(group));
  }
  return Object.fromEntries(operations);
}
