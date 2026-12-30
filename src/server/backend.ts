import type { ContractDefinition, GraphContract, QueryRootsOf, RootContract } from "../common/contract.js";
import type { MutationAt, MutationInput, MutationOutput, MutationPath, MutationsOf } from "../common/mutations.js";
import type { ItemSelection, Operation, Selection } from "../common/query.js";
import type { ResourceSchema, SharedInput } from "../common/schema.js";
import type {
  CheckOperation,
  CheckSelection,
  LookupSelection,
  OperationFor,
  OperationResult,
  ResultFor,
  SelectionFor,
} from "../common/selection-types.js";
import type { QueryBudget } from "./limits.js";

type RootName<Roots> = Extract<keyof Roots, string>;
type LookupName<Roots> = {
  [Name in RootName<Roots>]: Roots[Name] extends { readonly byId: ResourceSchema } ? Name : never;
}[RootName<Roots>];

type ContextArgs<Context> = undefined extends Context ? [context?: Context] : [context: Context];

type ReadOperations<Roots extends RootContract, Context> = {
  execute<const Request extends OperationFor<Roots>>(
    operation: Request & CheckOperation<Roots, NoInfer<Request>>,
    ...args: ContextArgs<Context>
  ): Promise<OperationResult<Roots, Request>>;

  /** Execute one root without a root-name wrapper. */
  executeQuery<
    const Name extends RootName<Roots>,
    const Selected extends SelectionFor<Roots, Roots[Name]>,
  >(
    name: Name,
    selection: Selected & CheckSelection<NoInfer<Selected>, SelectionFor<Roots, Roots[Name]>>,
    ...args: ContextArgs<Context>
  ): Promise<ResultFor<Roots, Roots[Name], Selected>>;

  /** Look up one item. A missing item returns null. */
  executeById<
    const Name extends LookupName<Roots>,
    const Selected extends LookupSelection<Roots, Roots[Name]>,
  >(
    name: Name,
    id: SharedInput<Roots[NoInfer<Name>]["byId"]>,
    selection: Selected & CheckSelection<NoInfer<Selected>, LookupSelection<Roots, Roots[Name]>>,
    ...args: ContextArgs<Context>
  ): Promise<ResultFor<Roots, Roots[Name], Selected, "singleNullable">>;
};

export type ImplementedBackend<Contract extends ContractDefinition, Context> =
  ReadOperations<QueryRootsOf<NoInfer<Contract>>, Context> & {
    readonly contract: Contract;
    executeMutation<const Path extends MutationPath<MutationsOf<Contract>>>(
      path: Path,
      input: MutationInput<MutationsOf<Contract>, NoInfer<Path>>,
      ...args: ContextArgs<Context>
    ): Promise<MutationOutput<MutationAt<MutationsOf<Contract>, Path>>>;
  };

/** Transport inputs are validated against the contract before resolver dispatch. */
export type RuntimeBackend = {
  readonly contract: GraphContract;
  execute(operation: Operation, context?: unknown): Promise<Record<string, unknown>>;
  executeQuery(name: string, selection: Selection, context: unknown, budget?: QueryBudget): Promise<unknown>;
  executeById(name: string, id: unknown, selection: ItemSelection, context: unknown, budget?: QueryBudget): Promise<unknown>;
  executeMutation(path: readonly string[], input: unknown, context: unknown): Promise<unknown>;
};
