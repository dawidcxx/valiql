import { parseAsync } from "valibot";
import { isPlainObject } from "../common/objects.js";
import { defaultLimit, unpack, type ResultGroup } from "../common/query.js";
import type { PlannedEdge, ReadPlan } from "../common/selection.js";
import type { QueryBudget } from "./limits.js";
import type { BoundRoots } from "./resolvers.js";

type EdgeResult = { name: string; values: unknown[] };

/** Executes one operation. All batches share its context and, for HTTP, its budget. */
export class QueryExecution {
  constructor(
    private readonly resolvers: BoundRoots,
    private readonly context: unknown,
    private readonly budget?: QueryBudget,
  ) {}

  async root(plan: ReadPlan) {
    const resolver = this.resolvers.queries.get(plan.rootName);
    if (!resolver) throw new TypeError(`Missing root resolver "${plan.rootName}".`);

    const value = await resolver.root(this.args(plan));
    return this.result(plan, value);
  }

  async result(plan: ReadPlan, value: unknown) {
    const [result] = await this.batch(plan, [value]);
    return result;
  }

  private args(plan: ReadPlan) {
    const base = plan.args ? { context: this.context, args: plan.args } : { context: this.context };
    if (plan.kind === "cursor") {
      const cursor = { limit: defaultLimit, ...plan.pagination.cursor };
      return { ...base, cursor };
    }
    if (plan.kind === "page") {
      const page = { limit: defaultLimit, offset: 0, ...plan.pagination.page };
      return { ...base, page };
    }
    return base;
  }

  private async batch(plan: ReadPlan, values: readonly unknown[]): Promise<unknown[]> {
    const groups: ResultGroup[] = [];
    let listItems = 0;
    for (const value of values) {
      const group = unpack(plan.kind, value);
      if (plan.kind === "list") listItems += group.items.length;
      else this.budget?.record(plan, group.items.length);
      groups.push(group);
    }
    if (plan.kind === "list") this.budget?.record(plan, listItems, groups.length);

    // Flatten pages so each relationship runs once for all parents at this level.
    const pending = [];
    for (const group of groups) {
      for (const item of group.items) pending.push(parseAsync(plan.schema, item));
    }
    const parents = await Promise.all(pending);
    this.budget?.checkActive();
    if (!plan.fields && !plan.edges.length) return restoreGroups(groups, parents);
    if (!parents.every(isPlainObject)) {
      throw new TypeError("Only plain object DTOs support selecting fields or edges.");
    }

    const edges = await this.resolveEdges(plan, parents);
    const items = project(parents, plan.fields, edges);
    return restoreGroups(groups, items);
  }

  private async resolveEdges(plan: ReadPlan, parents: Record<string, unknown>[]): Promise<EdgeResult[]> {
    if (!parents.length || !plan.edges.length) return [];

    const root = this.resolvers.nodes.get(plan.nodeName);
    if (!root) throw new TypeError(`Missing node resolver "${plan.nodeName}".`);
    // Snapshot once for all siblings, before calling any asynchronous resolver.
    const keys = parents.map(root.key);
    return Promise.all(plan.edges.map(async edge => {
      const resolve = root.edges.get(edge.name);
      if (!resolve) throw new TypeError(`Missing edge resolver "${plan.rootName}.${edge.name}".`);

      const { matches } = edge;
      const indices = matches ? parents.flatMap((row, i) => matches(row) ? [i] : []) : undefined;
      if (indices?.length === 0) return { name: edge.name, values: [] };
      const results = await resolve(indices ? indices.map(i => parents[i]!) : parents, this.args(edge.plan));
      this.budget?.checkActive();
      if (!(results instanceof Map)) throw new TypeError(`Edge "${edge.name}" must return a Map.`);
      const selectedKeys = indices ? indices.map(i => keys[i]!) : keys;
      const ordered = selectedKeys.map(key => results.has(key) ? results.get(key) : missingResult(edge));
      const batch = await this.batch(edge.plan, ordered);
      if (!indices) return { name: edge.name, values: batch };
      // Leave holes for other variants; null is a valid selected result.
      const values: unknown[] = [];
      indices.forEach((index, i) => { values[index] = batch[i]; });
      return { name: edge.name, values };
    }));
  }
}

function missingResult(edge: PlannedEdge) {
  switch (edge.plan.kind) {
    case "list": return [];
    case "page": return { items: [], total: 0 };
    case "cursor": return { items: [], nextCursor: null };
    case "singleNullable": return null;
    case "single": throw new TypeError(`Edge "${edge.name}" is missing a required parent result.`);
  }
}

function project(
  parents: Record<string, unknown>[],
  fields: readonly string[] | undefined,
  edges: EdgeResult[],
) {
  return parents.map((parent, index) => {
    const entries: [string, unknown][] = [];
    for (const key of fields ?? Object.keys(parent)) {
      if (Object.hasOwn(parent, key)) entries.push([key, parent[key]]);
    }
    for (const edge of edges) {
      if (!Object.hasOwn(edge.values, index)) continue;
      if (Object.hasOwn(parent, edge.name)) {
        throw new TypeError(`Edge "${edge.name}" conflicts with a DTO field.`);
      }
      entries.push([edge.name, edge.values[index]]);
    }
    return Object.fromEntries(entries);
  });
}

function restoreGroups(groups: ResultGroup[], items: unknown[]) {
  let offset = 0;
  return groups.map(group => {
    const end = offset + group.items.length;
    const result = group.wrap(items.slice(offset, end));
    offset = end;
    return result;
  });
}
