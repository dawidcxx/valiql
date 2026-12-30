import { resolveEdge, type RootContract, type RootDefinition } from "../common/contract.js";
import { InvalidRequestError } from "../common/errors.js";
import { childPath, parameter } from "../common/http/parameters.js";
import { readBody, wireType } from "../common/http/wire.js";
import { getOwn } from "../common/objects.js";
import { defaultLimit, type ReadKind, type Selection } from "../common/query.js";
import { readFields, type Pagination } from "../common/selection.js";
import type { QueryLimits } from "./limits.js";

type Includes = Map<string, Includes>;

export function readSelection(
  roots: RootContract,
  root: RootDefinition,
  params: URLSearchParams,
  lookup: boolean,
  limits: Required<QueryLimits>,
): Selection {
  const query = new Parameters(params, limits.maxPageSize);
  const includes = readIncludes(query.take("include"), limits);
  const result = readNode(root, lookup ? "singleNullable" : root.kind, "", includes);
  query.checkUnused();
  return result;

  function readNode(definition: RootDefinition, kind: ReadKind, path: string, edges: Includes): Selection {
    const fields = readFields(definition.schema, query.fields(path));
    const pagination = query.pagination(kind, path);
    const args = definition.args && !(lookup && path === "")
      ? query.args(Object.keys(definition.args), path)
      : undefined;
    const children = new Map<string, Selection>();

    for (const [name, nested] of edges) {
      const edge = getOwn(definition.edges, name);
      if (!edge) throw new InvalidRequestError(`Unknown edge "${name}".`);
      const target = resolveEdge(roots, edge);
      const child = readNode(target.definition, target.kind, childPath(path, name), nested);
      children.set(name, child);
    }
    return { fields, args, ...pagination, edges: Object.fromEntries(children) };
  }
}

/** Consume only parameters supported by each selected path. */
class Parameters {
  private readonly remaining = new Map<string, string>();

  constructor(params: URLSearchParams, private readonly maxPageSize: number) {
    for (const [key, value] of params) {
      if (this.remaining.has(key)) throw new InvalidRequestError(`Duplicate query parameter "${key}".`);
      this.remaining.set(key, value);
    }
  }

  take(name: string, path = "") {
    const key = parameter(name, path);
    const value = this.remaining.get(key);
    this.remaining.delete(key);
    return value;
  }

  args(names: string[], path: string) {
    const args: Record<string, unknown> = {};
    for (const name of names) {
      const text = this.take(name, path);
      const typed = this.take(`:${name}`, path);
      if (text !== undefined && typed !== undefined) {
        throw new InvalidRequestError(`Duplicate argument "${parameter(name, path)}".`);
      }
      if (typed !== undefined) args[name] = readBody(typed, wireType);
      else if (text !== undefined) args[name] = text;
    }
    return args;
  }

  fields(path: string) {
    const text = this.take("fields", path);
    if (text === undefined) return;
    if (text === "") return [];
    const fields = text.split(",");
    if (fields.includes("")) {
      throw new InvalidRequestError(`Invalid field list in "${parameter("fields", path)}".`);
    }
    return fields;
  }

  pagination(kind: ReadKind, path: string): Pagination {
    if (kind !== "cursor" && kind !== "page") return {};
    const fallback = Math.min(defaultLimit, this.maxPageSize);
    const limit = this.integer("limit", path, fallback, 1);
    if (limit > this.maxPageSize) {
      throw new InvalidRequestError(`"${parameter("limit", path)}" exceeds ${this.maxPageSize}.`);
    }
    if (kind === "cursor") return { cursor: { limit, after: this.take("after", path) } };
    return { page: { limit, offset: this.integer("offset", path, 0, 0) } };
  }

  private integer(name: string, path: string, fallback: number, minimum: number) {
    const text = this.take(name, path);
    if (text === undefined) return fallback;
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < minimum) {
      throw new InvalidRequestError(`"${parameter(name, path)}" must be an integer of at least ${minimum}.`);
    }
    return value;
  }

  checkUnused() {
    const name = this.remaining.keys().next().value;
    if (name !== undefined) throw new InvalidRequestError(`Unexpected query parameter "${name}".`);
  }
}

function readIncludes(paths: string | undefined, limits: Required<QueryLimits>): Includes {
  const includes: Includes = new Map();
  if (paths === undefined) return includes;

  let edgeCount = 0;
  for (const path of paths.split(",")) {
    const names = path.split(".");
    if (names.length > limits.maxDepth) {
      throw new InvalidRequestError(`Include depth exceeds ${limits.maxDepth}.`);
    }
    let level = includes;
    for (const name of names) {
      if (!name) throw new InvalidRequestError("Invalid edge path in include.");
      let next = level.get(name);
      if (!next) {
        if (++edgeCount > limits.maxEdges) {
          throw new InvalidRequestError(`Selection exceeds ${limits.maxEdges} edges.`);
        }
        next = new Map();
        level.set(name, next);
      }
      level = next;
    }
  }
  return includes;
}
