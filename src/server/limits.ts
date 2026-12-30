import { InvalidRequestError } from "../common/errors.js";
import { selectedEdges, type Selection } from "../common/query.js";
import type { ReadPlan } from "../common/selection.js";

export type QueryLimits = {
  /** Maximum edges along one path. The root has depth zero. */
  readonly maxDepth?: number;
  /** Maximum distinct edge paths in the whole request. */
  readonly maxEdges?: number;
  /** Maximum requested limit for each cursor or offset page. */
  readonly maxPageSize?: number;
  /** Sum of the requested capacities of the root and every selected relationship. */
  readonly maxComplexity?: number;
  /** Maximum actual rows across all batches, including unpaginated roots. */
  readonly maxItems?: number;
};

export function resolveLimits(options: QueryLimits = {}): Required<QueryLimits> {
  const {
    maxDepth = 5,
    maxEdges = 32,
    maxPageSize = 100,
    maxComplexity = 10_000,
    maxItems = 5_000,
  } = options;
  const limits = { maxDepth, maxEdges, maxPageSize, maxComplexity, maxItems };
  for (const [key, value] of Object.entries(limits)) {
    const minimum = key === "maxDepth" || key === "maxEdges" ? 0 : 1;
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new TypeError(`${key} must be a safe integer of at least ${minimum}.`);
    }
  }
  return limits;
}

// A page of ten parents with two children each costs 10 * (1 + 2).
// The HTTP parser has already filled in all omitted page sizes.
function complexity(selection: Selection | ReadPlan): number {
  const pagination = "pagination" in selection ? selection.pagination : selection;
  const rows = pagination.cursor?.limit ?? pagination.page?.limit ?? 1;
  const children = "pagination" in selection
    ? selection.edges.map(edge => edge.plan)
    : selectedEdges(selection.edges).map(([, child]) => child);
  let costPerRow = 1;
  for (const child of children) {
    costPerRow += complexity(child);
  }
  return rows * costPerRow;
}

/** One budget per HTTP read, shared by every branch of its resolver tree. */
export class QueryBudget {
  private estimate: number;
  private items = 0;
  private failure?: InvalidRequestError;

  constructor(selection: Selection, private readonly limits: Required<QueryLimits>) {
    this.estimate = complexity(selection);
    this.checkComplexity(this.estimate);
  }

  /** Sibling resolvers and async validators can finish after a different branch failed. */
  checkActive() {
    if (this.failure) throw this.failure;
  }

  /** Charge a result before parsing its rows or starting its descendants. */
  record(plan: ReadPlan, count: number, groups = 1) {
    this.checkActive();
    if (plan.kind === "list") {
      // Replace the one estimated row per parent with the batch's actual size.
      this.estimate += (count - groups) * complexity(plan);
      this.checkComplexity(this.estimate);
    }
    const requested = plan.pagination.cursor?.limit ?? plan.pagination.page?.limit;
    if (requested !== undefined && count > requested) {
      this.reject(`Page exceeds the requested limit of ${requested}.`);
    }
    this.items += count;
    if (this.items > this.limits.maxItems) {
      this.reject(`Query exceeds ${this.limits.maxItems} result items.`);
    }
  }

  private checkComplexity(cost: number) {
    if (cost > this.limits.maxComplexity) {
      this.reject(`Query complexity exceeds ${this.limits.maxComplexity}.`);
    }
  }

  private reject(message: string): never {
    this.failure = new InvalidRequestError(message);
    throw this.failure;
  }
}
