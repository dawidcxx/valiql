import { expect, test } from "bun:test";
import { stringify } from "devalue";
import { Hono } from "hono";
import * as v from "valibot";
import { createClient } from "../src/client/index.js";
import { edge, graph, InvalidRequestError, json, list, mutation, single, singleNullable, validateGraph } from "../src/common/index.js";
import { valiqlMiddleware } from "../src/server/hono.js";
import { implement } from "../src/server/index.js";
import { wireType } from "../src/common/http/wire.js";

const when = new Date("2026-02-01T04:05:06Z");

function validate(schema: v.GenericSchema | v.GenericSchemaAsync) {
  validateGraph(graph({ value: single(schema) }));
}

test("undefined-carrying and optional schemas are rejected by graph validation", () => {
  expect(() => validate(v.undefined_())).toThrow(/undefined/);
  expect(() => validate(v.optional(v.string()))).toThrow(/optional/);
  expect(() => validate(v.exactOptional(v.string()))).toThrow(/exact_optional/);
  expect(() => validate(v.nullable(v.string(), "default"))).toThrow(/default/);
  expect(() => validate(v.fallback(v.string(), "x"))).toThrow(/fallback/);
  expect(() => validateGraph(graph({
    mutation: { noop: mutation({ input: v.nullish(v.string()), output: v.string() }) },
  }))).toThrow(/nullish/);
});

test("transforms require an input schema that encloses the output", () => {
  expect(() => validate(v.pipe(v.string(), v.transform(Number), v.number()))).toThrow(/accepts its output/);
  expect(() => validate(v.pipe(v.string(), v.transform(value => value)))).toThrow(/explicit output schema/);
  expect(() => validate(v.pipe(v.union([v.string(), v.number()]), v.transform(Number), v.number()))).not.toThrow();
  const narrow = v.literal("a");
  const wide = v.picklist(["a", "b"]);
  expect(() => validate(v.pipe(wide, v.transform(() => "a" as const), narrow))).not.toThrow();
  expect(() => validate(v.pipe(narrow, v.transform((): "a" | "b" => "b"), wide))).toThrow(/accepts its output/);
  expect(() => validate(v.pipe(v.unknown(), v.transform(String), v.unknown()))).toThrow(/unknown/);
  expect(() => validate(v.pipe(v.string(), v.description("id"), v.brand("Id")))).not.toThrow();
});

test("an unknown input can coerce dates when the output is explicitly validated", async () => {
  const JsDate = v.pipe(
    v.unknown(),
    v.transform(input => {
      if (typeof input === "string" || typeof input === "number") return new Date(input);
      return input;
    }),
    v.date(),
  );
  const contract = graph({ mutation: { echo: mutation({ input: JsDate, output: JsDate }) } });
  const backend = implement(contract, { mutation: { echo: date => date } });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const client = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  for (const value of [when, when.toISOString(), when.getTime()]) {
    expect(await client.mutation.echo(value)).toStrictEqual(when);
  }
  await expect(client.mutation.echo(false)).rejects.toBeInstanceOf(InvalidRequestError);
});

test("async transformed fields and nested containers round-trip through projected relationships", async () => {
  const Id = v.pipeAsync(
    v.union([v.string(), v.number()]),
    v.transformAsync(async text => Number(text)),
    v.number(),
    v.integer(),
  );
  const Node = v.strictObjectAsync({
    id: Id,
    times: v.array(v.date()),
    counts: v.arrayAsync(v.nullableAsync(Id)),
  });
  const contract = graph({
    nodes: list(Node, { byId: v.string(), edges: { parent: edge("nodes", singleNullable()) } }),
  });
  const item = { id: "1", times: [when], counts: ["2", null] };
  const backend = implement(contract, {
    nodes: {
      root: () => [item],
      byId: () => item,
      edges: {
        parent: parents => new Map(parents.map(({ id }) => [id, { ...item, id: String(id) }])),
      },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  const result = await http.query.nodes.byId("1", {
    fields: ["id", "counts"],
    edges: { parent: { fields: ["id", "times"] } },
  });
  expect(result).toEqual({ id: 1, counts: [2, null], parent: { id: 1, times: [when] } });
  expect(result.parent?.times[0]).toBeInstanceOf(Date);
});

test("rich mutation input reaches Valibot before the resolver and survives output validation", async () => {
  const Values = v.object({
    at: v.date(),
    large: v.bigint(),
    labels: v.set(v.string()),
    dates: v.map(v.string(), v.date()),
    numbers: v.array(v.number()),
  });
  const contract = graph({ mutation: { echo: mutation({ input: Values, output: Values }) } });
  const backend = implement(contract, {
    mutation: { echo: data => data },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const client = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  const data = {
    at: when, large: 12345678901234567890n, labels: new Set(["x"]),
    dates: new Map([["y", when]]), numbers: [-0, Infinity, -Infinity],
  };
  const result = await client.mutation.echo(data);
  expect(result).toStrictEqual(data);
  expect(result.dates.get("y")).toBeInstanceOf(Date);
  expect(Object.is(result.numbers[0], -0)).toBe(true);

  const bad = await app.request("/valiql/mutations/echo", {
    method: "POST", headers: { "Content-Type": wireType }, body: "not a serialized value",
  });
  expect(bad.status).toBe(400);
  await expect(client.mutation.echo({ ...data, at: new Date(NaN) })).rejects.toBeInstanceOf(InvalidRequestError);
});

test("json() accepts opaque JSON and rejects cycles and non-JSON values", async () => {
  expect(() => validate(v.object({ nested: v.lazy(() => v.string()) }))).toThrow(/nested.*lazy/);
  expect(() => validate(v.custom(() => true))).toThrow(/custom/);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const invalid of [cycle, new Array(1), { value: undefined }, [Infinity], when, new Map()]) {
    expect(v.safeParse(json(), invalid).success).toBe(false);
  }

  const Blob = v.object({ data: json() });
  const contract = graph({ fields: single(Blob) });
  const backend = implement(contract, { fields: { root: () => ({ data: { a: [1, "x", null, true] } }) } });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const client = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  expect(await client.query.fields()).toStrictEqual({ data: { a: [1, "x", null, true] } });
});

test("nested containers validate parsed values with transform schemas", async () => {
  const Count = v.pipe(v.union([v.string(), v.number()]), v.transform(Number), v.number());
  const Payload = v.object({
    entries: v.record(v.string(), v.tuple([Count, v.date()])),
    indexed: v.map(Count, v.set(Count)),
    nested: v.intersect([
      v.object({ label: v.string() }),
      v.object({ count: Count }),
    ]),
  });
  const contract = graph({ value: single(Payload) });
  const data = {
    entries: { "2": ["4", when] },
    indexed: new Map([["1", new Set(["2", "3"])]]),
    nested: { label: "x", count: "1" },
  } satisfies v.InferInput<typeof Payload>;
  const backend = implement(contract, { value: { root: () => data } });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  const response = await http.query.value();
  expect(response).toStrictEqual(await backend.executeQuery("value", {}));
  expect(response.indexed.get(1)).toEqual(new Set([2, 3]));
  expect(response.entries[2]).toStrictEqual([4, when]);
});

test("ambiguous unions are rejected, while tagged variants are accepted", async () => {
  const Count = v.pipe(v.union([v.string(), v.number()]), v.transform(Number), v.number());
  expect(() => validateGraph(graph({
    value: single(v.union([
      v.object({ id: Count }),
      v.object({ id: v.number(), name: v.string() }),
    ])),
  }))).toThrow(/Ambiguous union/);
  expect(() => validateGraph(graph({ value: single(v.union([v.date(), v.string()])) })))
    .toThrow(/Ambiguous union/);

  const Variant = v.variant("type", [
    v.pipe(
      v.object({ type: v.literal("count"), count: Count }),
      v.transform(({ type, count }) => ({ type, count })),
      v.object({ type: v.literal("count"), count: v.number() }),
    ),
    v.object({ type: v.literal("empty") }),
  ]);
  const Payload = v.object({ variant: Variant, async: v.union([v.number(), v.boolean()]) });
  const contract = graph({ value: single(Payload) });
  const backend = implement(contract, {
    value: { root: () => ({ variant: { type: "count", count: "3" }, async: true }) },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  expect(await http.query.value()).toStrictEqual({
    variant: { type: "count", count: 3 }, async: true,
  });
});

test("unsupported instance schemas are rejected by graph validation", () => {
  expect(() => validate(v.instance(Uint8Array))).toThrow(/instance/);
});

test("plain JSON decodes Date, bigint, Map and Set before schema validation", async () => {
  const Payload = v.object({
    when: v.date(),
    big: v.bigint(),
    labels: v.set(v.string()),
    byDate: v.map(v.string(), v.date()),
  });
  const contract = graph({
    query: { value: single(Payload) },
    mutation: { echo: mutation({ input: Payload, output: Payload }) },
  });
  const item = {
    when,
    big: 12345678901234567890n,
    labels: new Set(["x", "y"]),
    byDate: new Map([["a", when]]),
  };
  const backend = implement(contract, {
    query: { value: { root: () => item } },
    mutation: { echo: data => data },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const client = createClient(contract, {
    baseUrl: "/valiql",
    fetch: (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("Accept", "application/json");
      return app.request(url, { ...init, headers });
    },
  });
  const result = await client.query.value();
  expect(result).toEqual(item);
  expect(result.when).toBeInstanceOf(Date);
  expect(result.labels).toBeInstanceOf(Set);
  expect(result.byDate.get("a")).toBeInstanceOf(Date);
  expect(await client.mutation.echo(item)).toEqual(item);

  const body = JSON.stringify({
    when: when.toISOString(),
    big: "12345678901234567890",
    labels: ["x", "y"],
    byDate: [["a", when.toISOString()]],
  });
  const response = await app.request("/valiql/mutations/echo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    when: when.toISOString(),
    big: "12345678901234567890",
    labels: ["x", "y"],
    byDate: [["a", when.toISOString()]],
  });
});

test("plain JSON follows variants and disjoint unions inside selected edges", async () => {
  const Event = v.variant("type", [
    v.object({ type: v.literal("time"), value: v.nullable(v.date()) }),
    v.object({ type: v.literal("ids"), value: v.union([v.set(v.bigint()), v.boolean()]) }),
  ]);
  const contract = validateGraph(graph({
    rows: list(v.strictObject({ id: v.string() }), {
      edges: { events: list(v.object({ event: Event, other: v.string() })) },
    }),
  }));
  const time = { type: "time", value: when.getTime() };
  const ids = { type: "ids", value: ["10", "20"] };
  const client = createClient(contract, {
    baseUrl: "/valiql",
    fetch: () => Response.json([{ id: "row", events: [{ event: time }, { event: ids }] }]),
  });
  const read = () => client.query.rows({ edges: { events: { fields: ["event"] } } });
  expect(await read()).toStrictEqual([{
    id: "row",
    events: [{ event: { type: "time", value: when } }, { event: { type: "ids", value: new Set([10n, 20n]) } }],
  }]);
  ids.value.push("bad");
  await expect(read()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
});

test("the wire contains only parsed and projected public output", async () => {
  const Public = v.object({
    redacted: v.pipe(v.string(), v.transform(() => "public"), v.string()),
    unselected: v.string(),
  });
  const contract = graph({ value: single(Public) });
  const source = { redacted: "secret-before-transform", unselected: "hidden", private: "password" };
  const backend = implement(contract, { value: { root: () => source } });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const response = await app.request("/valiql/value?fields=redacted", { headers: { Accept: wireType } });
  expect(response.headers.get("Vary")).toContain("Accept");
  expect(response.headers.get("Content-Type")).toContain(wireType);
  const text = await response.text();
  expect(text).toContain("public");
  expect(text).not.toContain("secret");
  expect(text).not.toContain("hidden");
  expect(text).not.toContain("password");
});

test("typed responses must pass declared validators even inside projected fields and errors", async () => {
  const Count = v.pipe(v.union([v.string(), v.number()]), v.transform(Number), v.number(), v.integer());
  const contract = graph({
    query: { counts: list(v.object({ count: Count, name: v.string() })) },
    mutation: {
      count: mutation({
        input: v.string(),
        output: v.union([Count, v.object({ code: v.literal("BAD"), message: v.string() })]),
      }),
    },
  });
  let payload: unknown;
  const client = createClient(contract, {
    baseUrl: "/valiql",
    fetch: () => new Response(stringify(payload), { headers: { "Content-Type": wireType } }),
  });
  for (const bad of [false, 2.5, null, undefined]) {
    payload = [{ count: bad }];
    await expect(client.query.counts({ fields: ["count"] })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    payload = bad;
    await expect(client.mutation.count("1")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  }
  payload = { code: "WRONG", message: "bad" };
  await expect(client.mutation.count("1")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  payload = { ok: true };
  await expect(client.mutation.count("1")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
});
