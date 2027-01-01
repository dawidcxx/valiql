import type { Context, Env, MiddlewareHandler } from "hono";
import { describeGraph, type ContractDefinition, type GraphValidationOptions, type RootContract } from "../common/contract.js";
import { InvalidRequestError, NotFoundError, ServerError, ValiqlError, readErrorBody } from "../common/errors.js";
import type { ValiqlErrorBody } from "../common/errors.js";
import { decodeJson } from "../common/http/json-codec.js";
import { readBody, respond, wireType } from "../common/http/wire.js";
import { isMutation, type MutationTree } from "../common/mutations.js";
import { getOwn } from "../common/objects.js";
import { InvalidOperationError } from "../common/selection.js";
import type { ImplementedBackend, RuntimeBackend } from "./backend.js";
import { readSelection } from "./http-selection.js";
import { QueryBudget, resolveLimits, type QueryLimits } from "./limits.js";

export type { QueryLimits } from "./limits.js";

type Awaitable<Value> = Value | PromiseLike<Value>;
type MappedError = { readonly status: number; readonly body: ValiqlErrorBody };
type ErrorMapper = (error: unknown) => Awaitable<MappedError | undefined>;
type ContextFactory<Value, Environment extends Env> = (context: Context<Environment>) => Awaitable<Value>;

export type ValiqlMiddlewareOptions<Value, Environment extends Env = Env> = GraphValidationOptions & {
  /** Match the prefix passed to app.use(). Defaults to "/valiql". */
  readonly basePath?: string;
  readonly limits?: QueryLimits;
  readonly mapError?: ErrorMapper;
} & (undefined extends Value
  ? { readonly getContext?: ContextFactory<Value, Environment> }
  : { readonly getContext: ContextFactory<Value, Environment> });

export function valiqlMiddleware<
  const Contract extends ContractDefinition,
  Value,
  Environment extends Env = Env,
>(
  backend: Omit<ImplementedBackend<Contract, Value>, "execute">,
  ...args: undefined extends Value
    ? [options?: ValiqlMiddlewareOptions<NoInfer<Value>, Environment>]
    : [options: ValiqlMiddlewareOptions<NoInfer<Value>, Environment>]
): MiddlewareHandler<Environment>;
export function valiqlMiddleware<Environment extends Env>(
  backend: Omit<RuntimeBackend, "execute">,
  options?: ValiqlMiddlewareOptions<unknown, Environment>,
): MiddlewareHandler<Environment> {
  const prefix = (options?.basePath ?? "/valiql").replace(/\/+$/, "");
  const limits = resolveLimits(options?.limits);
  const { roots, mutations } = describeGraph(backend.contract, options?.validate);

  return async (c, next) => {
    const url = new URL(c.req.url);
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return next();
    const accept = c.req.header("Accept");

    try {
      const path = readPath(url.pathname.slice(prefix.length));
      const read = matchRead(roots, path);
      const mutation = matchMutation(mutations, path);
      if (!read && !mutation) throw new NotFoundError();
      if (mutation && c.req.method === "POST") {
        const contentType = c.req.header("Content-Type");
        const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
        if (contentType?.includes(",") || (mediaType !== "application/json" && mediaType !== wireType)) {
          return respondError({
            code: "UNSUPPORTED_MEDIA_TYPE",
            message: `Expected application/json or ${wireType}.`,
          }, 415, accept);
        }
        const body = readBody(await c.req.text(), mediaType);
        const input = mediaType === wireType ? body : decodeJson(body, mutation.definition.input);
        const context = await options?.getContext?.(c);
        const result = await backend.executeMutation(mutation.path, input, context);
        return respond(result, accept);
      }

      if (read && c.req.method === "GET") {
        const { name, root, id } = read;
        const selection = readSelection(roots, root, url.searchParams, id !== undefined, limits);
        const budget = new QueryBudget(selection, limits);
        const context = await options?.getContext?.(c);
        if (id === undefined) {
          const result = await backend.executeQuery(name, selection, context, budget);
          return respond(result, accept);
        }

        const item = await backend.executeById(name, id, selection, context, budget);
        if (item === null) throw new NotFoundError();
        return respond(item, accept);
      }

      const allowed = [];
      if (read) allowed.push("GET");
      if (mutation) allowed.push("POST");
      return methodNotAllowed(allowed.join(", "), accept);
    } catch (error) {
      return errorResponse(error, options?.mapError, accept);
    }
  };
}

function matchRead(roots: RootContract, path: string[]) {
  const [name, id] = path;
  if (!name || path.length > 2) return;
  const root = getOwn(roots, name);
  if (!root || (id !== undefined && !root.byId)) return;
  return { name, root, id };
}

function matchMutation(tree: MutationTree, path: string[]) {
  const [prefix, name, leaf] = path;
  if (prefix !== "mutations" || !name || path.length > 3) return;
  const entry = getOwn(tree, name);
  if (isMutation(entry)) return leaf === undefined ? { path: [name], definition: entry } : undefined;
  const definition = leaf ? getOwn(entry, leaf) : undefined;
  return isMutation(definition) ? { path: [name, leaf!], definition } : undefined;
}

function readPath(pathname: string) {
  const path = pathname.replace(/^\/|\/$/g, "");
  if (path === "") return [];
  try {
    return path.split("/").map(decodeURIComponent);
  } catch {
    throw new InvalidRequestError("Malformed URL path.");
  }
}

function methodNotAllowed(allow: string, accept?: string) {
  return respond({ code: "METHOD_NOT_ALLOWED", message: "Method not allowed." }, accept, {
    status: 405,
    headers: { Allow: allow },
  });
}

async function mapException(error: unknown, mapError?: ErrorMapper): Promise<MappedError | undefined> {
  if (error instanceof InvalidOperationError) error = new InvalidRequestError(error.message);
  if (error instanceof ValiqlError && error.status !== undefined) {
    return { status: error.status, body: error.body };
  }
  return mapError?.(error);
}

function respondError(body: ValiqlErrorBody, status: number, accept?: string) {
  const { code, message, details } = body;
  const payload = details === undefined ? { code, message } : { code, message, details };
  return respond(payload, accept, { status });
}

async function errorResponse(error: unknown, mapError?: ErrorMapper, accept?: string) {
  try {
    const mapped = await mapException(error, mapError);
    if (mapped !== undefined) {
      const body = readErrorBody(mapped.body);
      if (!body || !Number.isInteger(mapped.status) || mapped.status < 400 || mapped.status > 599) {
        throw new TypeError("Expected a valiql error body and a 4xx or 5xx status.");
      }
      return respondError(body, mapped.status, accept);
    }
  } catch (mappingError) {
    console.error("Could not map valiql error:", mappingError);
  }
  console.error("Unhandled valiql error:", error);
  return respondError(new ServerError().body, 500, accept);
}
