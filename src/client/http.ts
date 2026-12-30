import { parseAsync } from "valibot";
import type { GraphValidationOptions } from "../common/contract.js";
import { errorFromResponse, InvalidRequestError, ValiqlError } from "../common/errors.js";
import { decodeJson } from "../common/http/json-codec.js";
import { decode, encode, isWireType, wireType } from "../common/http/wire.js";
import type { ResourceSchema } from "../common/schema.js";

export type HttpClientOptions = GraphValidationOptions & {
  readonly baseUrl: string | URL;
  readonly fetch?: (url: string, init?: RequestInit) => Response | PromiseLike<Response>;
  readonly headers?: HeadersInit;
};

type Request =
  | { method: "GET"; params: URLSearchParams }
  | { method: "POST"; input: unknown };

export type ParseResult = (schema: ResourceSchema, value: unknown) => Promise<unknown>;
type Validator = (body: unknown, parse: ParseResult) => Promise<unknown>;

export function httpRequest(options: HttpClientOptions) {
  const baseUrl = String(options.baseUrl).replace(/\/+$/, "");
  const fetcher = options.fetch?.bind(options) ?? globalThis.fetch.bind(globalThis);

  return async (path: readonly string[], request: Request, validate: Validator) => {
    const url = requestUrl(baseUrl, path, request);
    const headers = new Headers(options.headers);
    headers.set("Accept", `${wireType}, application/json;q=0.9`);
    const init: RequestInit = { method: request.method, headers };
    if (request.method === "POST") {
      headers.set("Content-Type", wireType);
      init.body = encodeInput(request.input, "Mutation input");
    }

    let response: Response;
    try {
      response = await fetcher(url, init);
    } catch (cause) {
      throw new ValiqlError({ code: "NETWORK_ERROR", message: "Could not reach valiql." }, undefined, { cause });
    }
    return readResponse(response, validate);
  };
}

function requestUrl(base: string, path: readonly string[], request: Request) {
  for (const segment of path) {
    if (typeof segment !== "string" || segment === "" || segment === "." || segment === "..") {
      throw new InvalidRequestError("HTTP path segments cannot be empty, '.' or '..'.");
    }
  }
  const query = request.method === "GET" ? request.params.toString() : "";
  const url = `${base}/${path.map(encodeURIComponent).join("/")}`;
  return query ? `${url}?${query}` : url;
}

export function encodeInput(value: unknown, label: string) {
  try {
    return encode(value);
  } catch (cause) {
    throw new InvalidRequestError(`${label} is not serializable.`, undefined, { cause });
  }
}

async function readResponse(response: Response, validate: Validator) {
  const typed = isWireType(response.headers.get("Content-Type"));
  let payload: unknown;
  try {
    payload = decode(await response.text(), typed);
  } catch (cause) {
    if (!response.ok) throw errorFromResponse(response.status, undefined);
    throw invalidResponse(response, cause);
  }
  if (!response.ok) throw errorFromResponse(response.status, payload);

  try {
    return await validate(payload, typed ? parseAsync : parseJson);
  } catch (cause) {
    throw invalidResponse(response, cause);
  }
}

function parseJson(schema: ResourceSchema, value: unknown) {
  return parseAsync(schema, decodeJson(value, schema));
}

function invalidResponse(response: Response, cause: unknown) {
  const body = { code: "INVALID_RESPONSE", message: "Unexpected valiql response." };
  return new ValiqlError(body, response.status, { cause });
}
