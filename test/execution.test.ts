import { expect, test } from "bun:test";
import { Hono } from "hono";
import { number, object, objectAsync, pipe, pipeAsync, string, transform, transformAsync, union } from "valibot";
import { cursor, edge, graph, list, page, single, singleNullable } from "../src/common/index.js";
import { valiqlMiddleware, type QueryLimits } from "../src/server/hono.js";
import { implement } from "../src/server/index.js";

test("scalar and piped object projections fail before context or resolver work", async () => {
  const Mapped = pipe(
    object({ id: string(), name: string() }),
    transform(item => ({ id: item.id, name: item.id })),
    object({ id: string(), name: string() }),
  );
  const contract = graph({
    names: list(string()),
    mapped: list(Mapped),
  });
  let calls = 0;
  const root = () => {
    calls++;
    return [];
  };
  const app = new Hono();
  const backend = implement(contract, { names: { root }, mapped: { root } });
  app.use("/valiql/*", valiqlMiddleware(backend, { getContext: () => { calls++; } }));
  for (const path of ["names?fields=id", "mapped?fields=typo", "mapped?fields=", "mapped?fields=name"]) {
    const response = await app.request(`/valiql/${path}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_REQUEST" });
  }
  expect(calls).toBe(0);
});

function listApp(limits: QueryLimits) {
  const calls: string[] = [];
  const Id = pipe(string(), transform(id => {
    calls.push("parse");
    return id;
  }), string());
  const contract = graph({
    nodes: list(object({ id: Id }), { edges: { children: edge("nodes", page()) } }),
  });
  const backend = implement(contract, {
    nodes: {
      root: () => {
        calls.push("root");
        return [{ id: "a" }, { id: "b" }];
      },
      edges: {
        children: parents => {
          calls.push("children");
          return new Map(parents.map(({ id }) => [id, { items: [], total: 0 }]));
        },
      },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend, { limits }));
  return { app, calls };
}

test("unpaginated roots are charged at actual size before parsing or traversing edges", async () => {
  const url = "/valiql/nodes?include=children&limit[children]=2";
  for (const limits of [{ maxItems: 1 }, { maxComplexity: 5 }]) {
    const { app, calls } = listApp(limits);
    expect((await app.request(url)).status).toBe(400);
    expect(calls).toEqual(["root"]);
  }
  const { app, calls } = listApp({ maxComplexity: 6, maxItems: 2 });
  expect((await app.request(url)).status).toBe(200);
  expect(calls).toEqual(["root", "parse", "parse", "children"]);
});

const Node = object({ id: string() });
const graphWithParent = graph({
  nodes: list(Node, { edges: { parent: edge("nodes", singleNullable()) } }),
  viewer: single(Node),
});

test("batched relationships preserve missing parents, duplicates and input order", async () => {
  const batches: string[][] = [];
  const backend = implement(graphWithParent, {
    nodes: {
      root: () => [{ id: "a" }, { id: "b" }, { id: "a" }],
      edges: {
        parent: parents => {
          batches.push(parents.map(item => item.id));
          return new Map([["a", { id: "b" }]]);
        },
      },
    },
    viewer: { root: () => ({ id: "a" }) },
  });
  const result = await backend.execute({
    nodes: { fields: [], edges: { parent: { edges: { parent: {} } } } },
    viewer: {},
  });
  expect(result).toEqual({
    nodes: [
      { parent: { id: "b", parent: null } },
      { parent: null },
      { parent: { id: "b", parent: null } },
    ],
    viewer: { id: "a" },
  });
  expect(batches).toEqual([["a", "b", "a"], ["b", "b"]]);
});

test("custom keys use parsed fields before projection and align unordered maps", async () => {
  const keys: string[] = [];
  const contract = graph({
    summaries: list(object({
      day: pipe(union([string(), number()]), transform(Number), number()),
      region: string(),
    }), {
      key: row => {
        const key = `${row.region}:${row.day}`;
        keys.push(key);
        return key;
      },
      edges: { orders: edge("orders"), first: edge("orders", singleNullable()) },
    }),
    orders: list(string()),
  });
  const backend = implement(contract, {
    summaries: {
      root: () => [{ day: "01", region: "a" }, { day: "01", region: "b" }],
      edges: {
        orders: async () => new Map([["b:1", ["second"]], ["a:1", ["first"]]]),
        first: () => new Map([["b:1", "second"]]),
      },
    },
    orders: { root: () => [] },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const response = await app.request("/valiql/summaries?fields=&include=orders,first");
  expect(await response.json()).toEqual([
    { orders: ["first"], first: null }, { orders: ["second"], first: "second" },
  ]);
  expect(keys).toEqual(["a:1", "b:1"]);
});

test("missing map entries use the selected shape and required singles reject", async () => {
  const contract = graph({
    viewer: single(Node, {
      key: row => row.id.length,
      edges: {
        recent: edge("events"), all: edge("events", list()), page: edge("events", page()),
        latest: edge("events", single()), maybe: edge("events", singleNullable()),
      },
    }),
    events: cursor(string()),
  });
  const empty = () => new Map<never, never>();
  const backend = implement(contract, {
    viewer: {
      root: () => ({ id: "x" }),
      edges: { recent: empty, all: () => new Map([[1, ["override"]]]), page: empty, latest: empty, maybe: empty },
    },
    events: { root: () => ({ items: [], nextCursor: null }) },
  });
  expect(await backend.executeQuery("viewer", { edges: { recent: {}, all: {}, page: {}, maybe: {} } }))
    .toEqual({ id: "x", recent: { items: [], nextCursor: null }, all: ["override"], page: { items: [], total: 0 }, maybe: null });
  await expect(backend.executeQuery("viewer", { edges: { latest: {} } })).rejects.toThrow('Edge "latest"');
});

test("positional batch results are rejected", async () => {
  for (const results of [[], [null]]) {
    const backend = implement(graphWithParent, {
      nodes: {
        root: () => [{ id: "a" }],
        // @ts-expect-error Edge results must be keyed by parent.
        edges: { parent: () => results },
      },
      viewer: { root: () => ({ id: "a" }) },
    });
    await expect(backend.executeQuery("nodes", { edges: { parent: {} } })).rejects.toThrow('Edge "parent"');
  }
});

test("a resolver cannot change the page size used for budget checks", async () => {
  const contract = graph({ nodes: cursor(Node) });
  const backend = implement(contract, {
    nodes: {
      root: ({ cursor }) => {
        Object.assign(cursor, { limit: 2 });
        return { items: [{ id: "a" }, { id: "b" }], nextCursor: null };
      },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  expect((await app.request("/valiql/nodes?limit=1")).status).toBe(400);
});

test("a failed budget prevents outstanding sibling batches from starting descendants", async () => {
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const Slow = objectAsync({
    id: pipeAsync(string(), transformAsync(async id => {
      calls.push(`parse:${id}`);
      await pending;
      return id;
    }), string()),
  });
  const contract = graph({
    root: single(Node, {
      edges: {
        parsing: edge("slow", single()),
        waiting: edge("slow", single()),
        oversized: edge("slow", page()),
      },
    }),
    slow: list(Slow, { edges: { parent: edge("root", single()) } }),
  });
  const backend = implement(contract, {
    root: {
      root: () => ({ id: "root" }),
      edges: {
        parsing: () => new Map([["root", { id: "first" }]]),
        waiting: async () => {
          await pending;
          return new Map([["root", { id: "second" }]]);
        },
        oversized: () => new Map([["root", { items: [{ id: "a" }, { id: "b" }], total: 2 }]]),
      },
    },
    slow: {
      root: () => [],
      edges: { parent: parents => {
        calls.push("parent");
        return new Map(parents.map(parent => [parent.id, parent]));
      } },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend, { limits: { maxItems: 3 } }));
  const response = await app.request("/valiql/root?include=parsing.parent,waiting.parent,oversized");
  expect(response.status).toBe(400);
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(calls).toEqual(["parse:first"]);
});
