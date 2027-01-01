import { defaultStringifyOperations, parse, stringify } from "devalue";
import { InvalidRequestError } from "../errors.js";

// Only peers explicitly requesting this version use the lossless format.
// Plain JSON remains available at the same URLs for clients that send application/json.
export const wireType = "application/vnd.valiql.v1+json";

export function isWireType(contentType: string | null | undefined) {
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() === wireType;
}

export function encode(value: unknown): string {
  return stringify(value, undefined, {
    operations: {
      typeOf(value: unknown) {
        requireDefined(value);
        return defaultStringifyOperations.typeOf(value);
      },
      hasOwn(value: object, key: string | number) {
        const present = Object.hasOwn(value, key);
        if (!present && Array.isArray(value)) throw new TypeError("Sparse arrays are unsupported.");
        return present;
      },
      // A subarray must never expose unrelated bytes in the backing buffer.
      viewInfo(view: ArrayBufferView) {
        const info = defaultStringifyOperations.viewInfo(view);
        if (info.byteLength === info.bufferByteLength) return info;
        const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
        return { ...info, buffer: bytes.buffer, bufferByteLength: bytes.byteLength, byteOffset: 0 };
      },
    },
  });
}

export function decode(text: string, typed: boolean): unknown {
  return typed ? parse(text) : JSON.parse(text);
}

export function readBody(text: string, contentType?: string): unknown {
  const typed = isWireType(contentType);
  if (!typed && text === "") return undefined;
  try {
    return decode(text, typed);
  } catch {
    throw new InvalidRequestError(typed ? "Malformed valiql request body." : "Expected a JSON request body.");
  }
}

/** Only an explicit preference for the versioned format opts a peer into it. */
function prefersWire(accept = "") {
  let wire = 0;
  let json = 0;
  for (const range of accept.toLowerCase().split(",")) {
    const [type, ...parameters] = range.trim().split(/\s*;\s*/);
    if (type !== wireType && type !== "application/json") continue;
    const quality = parameters.find(parameter => parameter.startsWith("q="));
    const weight = quality === undefined ? 1 : Number(quality.slice(2));
    if (!(weight > 0 && weight <= 1)) continue;
    if (type === wireType) wire = Math.max(wire, weight);
    else json = Math.max(json, weight);
  }
  return wire > 0 && wire >= json;
}

export function respond(value: unknown, accept?: string, init?: ResponseInit) {
  const typed = prefersWire(accept);
  const body = typed ? encode(value) : JSON.stringify(value, jsonValue);
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", typed ? wireType : "application/json");
  headers.append("Vary", "Accept");
  return new Response(body, { ...init, headers });
}

function jsonValue(_key: string, value: unknown) {
  requireDefined(value);
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("Expected a finite JSON number.");
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Map || value instanceof Set) return [...value];
  return value;
}

function requireDefined(value: unknown) {
  if (value === undefined) throw new TypeError("Cannot serialize undefined. Use null instead.");
}
