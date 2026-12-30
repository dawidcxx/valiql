import { objectAsync, parseAsync, safeParseAsync } from "valibot";
import { describeGraph, type ContractDefinition, type GraphContract, type GraphValidationOptions } from "../common/contract.js";
import { getOwn, isPlainObject } from "../common/objects.js";
import { InvalidOperationError, planRead, type ReadPlan } from "../common/selection.js";
import type { ImplementedBackend, RuntimeBackend } from "./backend.js";
import { QueryExecution } from "./execution.js";
import { bindResolvers, type Backend } from "./resolvers.js";

export function implement<const Contract extends GraphContract>(
  contract: Contract,
): { contract: Contract };
export function implement<const Contract extends ContractDefinition, Context = undefined>(
  contract: Contract,
  resolvers: Backend<NoInfer<Contract>, Context>,
  options?: GraphValidationOptions,
): ImplementedBackend<Contract, Context>;
export function implement(
  contract: GraphContract,
  resolvers?: unknown,
  options?: GraphValidationOptions,
): RuntimeBackend | { contract: GraphContract } {
  if (resolvers === undefined) return { contract };

  const graph = describeGraph(contract, options?.validate ?? true);
  const { roots } = graph;
  const { reads, mutations } = bindResolvers(graph, resolvers);

  return {
    contract,

    async executeQuery(name, selection, context, budget) {
      const plan = await parseArgs(planRead(roots, name, selection));
      return new QueryExecution(reads, context, budget).root(plan);
    },

    async executeById(name, id, selection, context, budget) {
      const root = getOwn(roots, name);
      const lookup = reads.queries.get(name)?.byId;
      if (!root?.byId || !lookup) {
        throw new InvalidOperationError(`Root field "${name}" does not support byId.`);
      }

      const plan = await parseArgs(planRead(roots, name, selection, "singleNullable"));
      const parsed = await safeParseAsync(root.byId, id);
      if (!parsed.success) {
        throw new InvalidOperationError(`Invalid ID for root field "${name}".`, { cause: parsed.issues });
      }
      const item = await lookup(parsed.output, { context });
      return new QueryExecution(reads, context, budget).result(plan, item);
    },

    async execute(operation, context) {
      if (!isPlainObject(operation) || Object.keys(operation).length === 0) {
        throw new InvalidOperationError("An operation must select at least one root field.");
      }
      // Check every root before starting any resolver.
      const selections = Object.entries(operation).map(([name, node]) => planRead(roots, name, node));
      const plans = await Promise.all(selections.map(parseArgs));
      const execution = new QueryExecution(reads, context);
      const results = await Promise.all(plans.map(plan => execution.root(plan)));
      return Object.fromEntries(plans.map((plan, index) => [plan.rootName, results[index]]));
    },

    async executeMutation(path, input, context) {
      if (!isMutationPath(path)) {
        throw new InvalidOperationError("A mutation path must name a mutation or a namespace and mutation.");
      }
      const mutation = mutations.get(JSON.stringify(path));
      if (!mutation) throw new InvalidOperationError(`Unknown mutation "${path.join(".")}".`);

      const parsed = await safeParseAsync(mutation.definition.input, input);
      if (!parsed.success) {
        throw new InvalidOperationError("Invalid mutation input.", { cause: parsed.issues });
      }
      const result = await mutation.resolve(parsed.output, { context });
      return parseAsync(mutation.definition.output, result);
    },
  } satisfies RuntimeBackend;
}

/** Validate every selected path once, even when its parent returns no rows. */
async function parseArgs(plan: ReadPlan): Promise<ReadPlan> {
  let args = plan.args;
  const entries = plan.argSchemas;
  if (entries && args) {
    const supplied: Record<string, unknown> = { ...args };
    for (const name of Object.keys(entries)) {
      if (!Object.hasOwn(supplied, name)) supplied[name] = null;
    }
    const parsed = await safeParseAsync(objectAsync(entries), supplied);
    if (!parsed.success) {
      throw new InvalidOperationError(`Invalid arguments for "${plan.rootName}".`, { cause: parsed.issues });
    }
    args = parsed.output;
  }
  const edges = await Promise.all(plan.edges.map(async edge => ({
    name: edge.name, plan: await parseArgs(edge.plan),
  })));
  return { ...plan, args, edges };
}

function isMutationPath(path: unknown) {
  if (!Array.isArray(path) || typeof path[0] !== "string") return false;
  return path.length === 1 || (path.length === 2 && typeof path[1] === "string");
}
