import { objectAsync, type InferInput } from "valibot";
import type { RootContract, RootDefinition } from "../common/contract.js";
import { InvalidRequestError } from "../common/errors.js";
import { getOwn, isPlainObject } from "../common/objects.js";
import { unpack, type Selection } from "../common/query.js";
import { objectEntries, type ResourceSchema } from "../common/schema.js";
import { InvalidOperationError, planRead, type ReadPlan } from "../common/selection.js";
import type { CheckSelection, LookupSelection, ResultFor, SelectionFor } from "../common/selection-types.js";
import type { ParseResult } from "./http.js";

type Query<Roots extends RootContract, Root extends RootDefinition,
  Allowed = SelectionFor<Roots, Root>> = {
  <const Selected extends Allowed | ({} extends Allowed ? undefined : never)>(
    selection: Selected & CheckSelection<NoInfer<Selected>, Allowed>,
  ): Promise<ResultFor<Roots, Root, Selected>>;
} & ({} extends Allowed ? () => Promise<ResultFor<Roots, Root, {}>> : {});

type Lookup<Roots extends RootContract, Root extends RootDefinition, Id> = {
  byId(id: Id): Promise<ResultFor<Roots, Root, {}, "single">>;
  byId<const Selected extends LookupSelection<Roots, Root> | undefined>(
    id: Id,
    selection: Selected & CheckSelection<NoInfer<Selected>, LookupSelection<Roots, Root>>,
  ): Promise<ResultFor<Roots, Root, Selected, "single">>;
};

type LookupId<Root, TransportId> = Root extends { readonly byId: infer Key extends ResourceSchema }
  ? TransportId & InferInput<Key>
  : never;

type LookupFor<Roots extends RootContract, Root extends RootDefinition, Id> =
  [LookupId<Root, Id>] extends [never] ? {} : Lookup<Roots, Root, LookupId<Root, Id>>;

export type QueryClient<Roots extends RootContract, Id = string> = {
  readonly [Name in keyof Roots]: Query<Roots, Roots[Name]> & LookupFor<Roots, Roots[Name], Id>;
};

type Get<Id> = (path: [string] | [string, Id], selection: Selection) => Promise<unknown>;

export function bindQueries<Id = string>(roots: RootContract, get: Get<Id>) {
  const queries = new Map<string, (selection?: Selection) => Promise<unknown>>();
  for (const [name, root] of Object.entries(roots)) {
    const query = (selection: Selection = {}) => get([name], selection);
    if (root.byId) {
      const byId = (id: Id, selection: Selection = {}) => get([name, id], selection);
      Object.assign(query, { byId });
    }
    queries.set(name, query);
  }
  return Object.fromEntries(queries);
}

export function planHttpRead(roots: RootContract, path: [string] | [string, string], selection: Selection) {
  try {
    return planRead(roots, path[0], selection, path.length === 2 ? "single" : undefined);
  } catch (error) {
    if (error instanceof InvalidOperationError) throw new InvalidRequestError(error.message);
    throw error;
  }
}

/** Prepare each projected schema once for the whole response, including nested pages. */
export class QueryDecoder {
  private readonly schema: ResourceSchema;
  private readonly children = new Map<string, QueryDecoder>();

  constructor(private readonly plan: ReadPlan, private readonly parse: ParseResult) {
    this.schema = plan.fields ? projectSchema(plan.schema, plan.fields) : plan.schema;
    for (const edge of plan.edges) {
      this.children.set(edge.name, new QueryDecoder(edge.plan, parse));
    }
  }

  async decode(body: unknown): Promise<unknown> {
    const { items, wrap } = unpack(this.plan.kind, body);
    const { cursor, page } = this.plan.pagination;
    const limit = cursor?.limit ?? page?.limit;
    if (limit !== undefined && items.length > limit) {
      throw new TypeError(`Page exceeds the requested limit of ${limit}.`);
    }
    const result = await Promise.all(Array.from(items, item => this.decodeItem(item)));
    return wrap(result);
  }

  private async decodeItem(item: unknown) {
    if (this.children.size === 0) {
      if (this.plan.fields && !isPlainObject(item)) throw new TypeError("Expected an object for selected fields.");
      return this.parse(this.schema, item);
    }

    // Keep relationship keys out of strict DTO validators.
    if (!isPlainObject(item)) throw new TypeError("Expected an object for selected edges.");
    const fields = Object.entries(item).filter(([key]) => !this.children.has(key));
    const dto = await this.parse(this.schema, Object.fromEntries(fields));
    if (!isPlainObject(dto)) throw new TypeError("Expected an object DTO for selected edges.");

    const selected = this.plan.edges.filter(({ matches }) => !matches || matches(dto));
    const edges = await Promise.all(selected.map(async ({ name }) => {
      if (!Object.hasOwn(item, name)) throw new TypeError(`Expected selected edge "${name}".`);
      return [name, await this.children.get(name)!.decode(item[name])] as const;
    }));
    return { ...dto, ...Object.fromEntries(edges) };
  }
}

function projectSchema(schema: ResourceSchema, fields: readonly string[]) {
  const entries = objectEntries(schema);
  const selected = new Map<string, ResourceSchema>();
  for (const field of fields) {
    const entry = getOwn(entries, field);
    if (!entry) throw new TypeError(`Unknown selected field "${field}".`);
    selected.set(field, entry);
  }
  return objectAsync(Object.fromEntries(selected));
}
