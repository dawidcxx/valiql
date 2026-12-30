import { expect, test } from "bun:test";
import { stringify } from "devalue";
import { Hono } from "hono";
import * as v from "valibot";
import { createClient } from "../src/client/index.js";
import { cursor, graph, InvalidRequestError, json, list, mutation, NotFoundError, ServerError, single, validateGraph } from "../src/common/index.js";
import { valiqlMiddleware } from "../src/server/hono.js";
import { implement } from "../src/server/index.js";
import { encode, respond, wireType } from "../src/common/http/wire.js";

const Count = v.pipe(v.union([v.string(), v.number()]), v.transform(Number), v.number(), v.integer());
const contract = graph({
  query: { counts: list(Count) },
  mutation: {
    count: mutation({
      input: v.string(),
      output: v.union([Count, v.object({
        code: v.literal("BAD"),
        message: v.pipe(v.string(), v.transform(text => text.toUpperCase()), v.string()),
      })]),
    }),
  },
});

test("custom transports return parsed backend results", async () => {
  const backend = implement(contract, {
    query: { counts: { root: () => [] } },
    mutation: {
      count: input => input === "bad"
        ? { code: "BAD", message: input }
        : input,
    },
  });
  const parsed = createClient(contract, {
    executeMutation: backend.executeMutation,
  });
  expect(await parsed.mutation.count("42")).toBe(42);
  expect(await parsed.mutation.count("bad")).toEqual({ code: "BAD", message: "BAD" });

  const invalid = createClient(contract, {
    executeMutation: async () => "not a number",
  });
  await expect(invalid.mutation.count("42")).rejects.toBeInstanceOf(v.ValiError);
});

test("a plain JSON fetch implementation validates with the provided graph schemas", async () => {
  const client = createClient(contract, {
    baseUrl: "/api/",
    headers: { "X-Request": "example" },
    fetch: (url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("X-Request")).toBe("example");
      expect(headers.get("Accept")).toContain(wireType);
      if (init?.method === "POST") {
        expect(headers.get("Content-Type")).toBe(wireType);
        expect(url).toBe("/api/mutations/count");
        return Response.json(3);
      }
      expect(url).toBe("/api/counts");
      return Response.json([2, 3]);
    },
  });
  expect(await client.query.counts()).toEqual([2, 3]);
  expect(await client.mutation.count("3")).toBe(3);
});

test("only explicit, acceptable wire requests receive the typed representation", async () => {
  const backend = implement(graph({ count: single(v.bigint()) }), {
    count: { root: () => 10n },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  for (const Accept of ["*/*", "application/json", `${wireType};q=0`, `application/json, ${wireType};q=0.1`]) {
    const response = await app.request("/valiql/count", { headers: { Accept } });
    expect(response.headers.get("Vary")).toContain("Accept");
    expect(response.headers.get("Content-Type")).toBe("application/json");
    expect(await response.json()).toBe("10");
  }
  const typed = await app.request("/valiql/count", {
    headers: { Accept: `application/json;q=0.5, ${wireType.toUpperCase()}` },
  });
  expect(typed.headers.get("Content-Type")).toBe(wireType);
  expect(await typed.text()).toBe(encode(10n));
});

test("typed errors preserve mapped details and built-in error classes", async () => {
  const backend = implement(graph({ values: list(v.string(), { byId: v.string() }) }), {
    values: {
      root: () => { throw new RangeError("outside range"); },
      byId: () => null,
    },
  });
  const app = new Hono();
  const details = { count: 10n, when: new Date("2026-01-01") };
  app.use("/valiql/*", valiqlMiddleware(backend, {
    mapError: error => {
      if (error instanceof RangeError) {
        return { status: 422, body: { code: "RANGE", message: error.message, details } };
      }
    },
  }));
  const client = createClient(backend.contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  await expect(client.query.values()).rejects.toMatchObject({ status: 422, code: "RANGE", details });
  await expect(client.query.values.byId("missing")).rejects.toBeInstanceOf(NotFoundError);
  const plain = await app.request("/valiql/values");
  expect(plain.status).toBe(422);
  expect(await plain.json()).toMatchObject({ details: { count: "10", when: details.when.toISOString() } });
});

test("unsupported mutation values fail before fetch", async () => {
  const writes = graph({ mutation: { echo: mutation({ input: json(), output: json() }) } });
  let requests = 0;
  const client = createClient(writes, {
    baseUrl: "/valiql",
    fetch: () => {
      requests++;
      return Response.json(null);
    },
  });
  const echo = client.mutation.echo as (value: unknown) => Promise<unknown>;
  class LocalOnly { value = 1; }
  for (const value of [Symbol("key"), new LocalOnly(), { fn: () => 0 }, undefined, { keys: [undefined] }]) {
    await expect(echo(value)).rejects.toBeInstanceOf(InvalidRequestError);
  }
  expect(requests).toBe(0);
});

test("both encoders reject undefined, including nested values and array holes", () => {
  for (const value of [undefined, { a: undefined }, new Set([undefined]), new Map([[1, undefined]]), new Array(1)]) {
    expect(() => encode(value)).toThrow();
    expect(() => respond(value, "application/json")).toThrow();
  }
  expect(() => respond(Infinity, "application/json")).toThrow();
});

test("graph validation defaults to the backend and is opt-in for clients and middleware", () => {
  const invalid = graph({ values: list(v.undefined_()) });
  expect(() => validateGraph(invalid)).toThrow(/undefined/);
  expect(() => implement(invalid, { values: { root: () => [] } })).toThrow(/undefined/);
  const backend = implement(invalid, { values: { root: () => [] } }, { validate: false });
  expect(() => valiqlMiddleware(backend)).not.toThrow();
  expect(() => valiqlMiddleware(backend, { validate: true })).toThrow(/undefined/);
  expect(() => createClient(invalid, { baseUrl: "/valiql" })).not.toThrow();
  expect(() => createClient(invalid, { baseUrl: "/valiql", validate: true })).toThrow(/undefined/);
});

test("fetch errors, malformed successes and malformed server errors are distinct", async () => {
  const values = graph({ numbers: cursor(v.number()) });
  const network = createClient(values, {
    baseUrl: "/valiql",
    fetch: () => { throw new Error("offline"); },
  });
  await expect(network.query.numbers()).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  const unavailable = createClient(values, {
    baseUrl: "/valiql",
    fetch: () => new Response("unavailable", { status: 503 }),
  });
  await expect(unavailable.query.numbers()).rejects.toBeInstanceOf(ServerError);
  for (const body of [
    "malformed",
    encode({ items: [1, 2], nextCursor: null }),
    stringify({ items: new Array(1), nextCursor: null }),
  ]) {
    const malformed = createClient(values, {
      baseUrl: "/valiql",
      fetch: () => new Response(body, { headers: { "Content-Type": `${wireType}; charset=utf-8` } }),
    });
    await expect(malformed.query.numbers({ cursor: { limit: 1 } }))
      .rejects.toMatchObject({ code: "INVALID_RESPONSE", status: 200 });
  }
});
