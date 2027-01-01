import { resolveEdge, type RootContract, type RootDefinition } from "./contract.js";
import { getOwn, isPlainObject } from "./objects.js";
import { selectedEdges } from "./query.js";
import type { CursorArgs, PageArgs, ReadKind } from "./query.js";
import { objectEntries, type ResourceSchema } from "./schema.js";

export class InvalidOperationError extends Error {
  override name = "InvalidOperationError";
}

export type Pagination = { readonly cursor?: CursorArgs; readonly page?: PageArgs };

export type PlannedEdge = {
  readonly matches?: (parent: Record<string, unknown>) => boolean;
  readonly name: string;
  readonly plan: ReadPlan;
};

/** A validated snapshot. Neither dispatch nor response decoding reads the caller's object again. */
export type ReadPlan = {
  readonly argSchemas: RootDefinition["args"];
  readonly args: Readonly<Record<string, unknown>> | undefined;
  readonly rootName: string;
  readonly nodeName: string;
  readonly kind: ReadKind;
  readonly schema: ResourceSchema;
  readonly fields: readonly string[] | undefined;
  readonly pagination: Pagination;
  readonly edges: readonly PlannedEdge[];
};

export function planRead(
  roots: RootContract,
  name: string,
  selection: unknown,
  kind?: ReadKind,
): ReadPlan {
  const ancestors = new Set<object>();
  const definition = getOwn(roots, name);
  if (!definition) throw new InvalidOperationError(`Unknown root field "${name}".`);
  return visit(name, definition, selection, kind ?? definition.kind);

  function visit(rootName: string, root: RootDefinition, node: unknown, readKind: ReadKind): ReadPlan {
    if (!isPlainObject(node) || ancestors.has(node)) {
      throw new InvalidOperationError(`Expected a non-circular selection for "${rootName}".`);
    }
    checkKeys(node, ["fields", "edges", "cursor", "page", "args"], rootName);
    const entries = ancestors.size === 0 && kind !== undefined ? undefined : root.args;
    if (node.args !== undefined) {
      if (!entries || !isPlainObject(node.args)) {
        throw new InvalidOperationError(`Unexpected arguments for "${rootName}".`);
      }
      checkKeys(node.args, Object.keys(entries), rootName);
    }
    const args = entries ? { ...node.args } : undefined;
    if (node.edges !== undefined && !isPlainObject(node.edges)) {
      throw new InvalidOperationError(`Edges selected on "${rootName}" must be an object.`);
    }

    const fields = readFields(root.schema, node.fields);
    const pagination = readPagination(readKind, node);
    const edges: PlannedEdge[] = [];

    ancestors.add(node);
    for (const [name, child] of selectedEdges(node.edges)) {
      const edge = getOwn(root.edges, name);
      if (!edge) throw new InvalidOperationError(`Unknown edge "${rootName}.${name}".`);
      const target = resolveEdge(roots, edge);
      const childName = "target" in edge ? edge.target : `${rootName}.${name}`;
      const plan = visit(childName, target.definition, child, target.kind);
      edges.push({ name, plan, ...("matches" in edge && { matches: edge.matches }) });
    }
    ancestors.delete(node);

    return { rootName, nodeName: root.nodeName ?? rootName, kind: readKind, schema: root.schema,
      argSchemas: entries, args, fields, pagination, edges };
  }
}

export function readFields(schema: ResourceSchema, fields: unknown): string[] | undefined {
  if (fields === undefined) return;
  if (!Array.isArray(fields)) throw new InvalidOperationError("Expected an array of field names.");

  const entries = objectEntries(schema);
  if (!entries) {
    throw new InvalidOperationError("Field projections require an object schema without a root pipeline.");
  }

  const names = new Set<string>();
  for (const field of fields) {
    if (typeof field !== "string") throw new InvalidOperationError("Field names must be strings.");
    if (!Object.hasOwn(entries, field)) {
      throw new InvalidOperationError(`Unknown field "${field}". Use edges to select relationships.`);
    }
    names.add(field);
  }
  return [...names];
}

function checkKeys(value: object, accepted: string[], name: string) {
  for (const key of Object.keys(value)) {
    if (!accepted.includes(key)) throw new InvalidOperationError(`Unknown option "${key}" for "${name}".`);
  }
}

function isInteger(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function readPagination(kind: ReadKind, selection: Record<string, unknown>): Pagination {
  const { cursor, page } = selection;
  if (cursor === undefined && page === undefined) return {};

  if (kind === "cursor" && page === undefined) {
    if (!isPlainObject(cursor) || !isInteger(cursor.limit, 1) ||
      (cursor.after !== undefined && typeof cursor.after !== "string")) {
      throw new InvalidOperationError("A cursor needs a positive limit and an optional after string.");
    }
    checkKeys(cursor, ["after", "limit"], "cursor");
    return { cursor: { limit: cursor.limit, after: cursor.after } };
  }

  if (kind === "page" && cursor === undefined) {
    if (!isPlainObject(page) || !isInteger(page.limit, 1) || !isInteger(page.offset, 0)) {
      throw new InvalidOperationError("A page needs a positive limit and a non-negative offset.");
    }
    checkKeys(page, ["offset", "limit"], "page");
    return { page: { limit: page.limit, offset: page.offset } };
  }

  throw new InvalidOperationError(`Invalid pagination for "${kind}".`);
}
