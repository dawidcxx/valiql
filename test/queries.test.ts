import { expect, test } from "bun:test";
import { Hono } from "hono";
import { number, object, pipe, string, transform, union } from "valibot";
import { createClient, createLocalClient } from "../src/client/index.js";
import { cursor, edge, graph, InvalidRequestError, list, NotFoundError, single, singleNullable } from "../src/common/index.js";
import { valiqlMiddleware, type QueryLimits } from "../src/server/hono.js";
import { implement } from "../src/server/index.js";
import { contract, type RequestContext } from "./contract.js";

function setup(limits: QueryLimits = {}) {
  const calls: string[] = [];
  const backend = implement<typeof contract, RequestContext>(contract, {
    query: {
      nodes: {
        root: ({ cursor, context }) => {
          calls.push(`root:${cursor.limit}`);
          return { items: ["a", "b"].map(id => ({ id, label: context.label })), nextCursor: null };
        },
        byId: (id, { context }) => id === "missing" ? null : { id, label: context.label },
        edges: {
          children: (parents, { page }) => {
            calls.push(`children:${page.limit}:${page.offset}`);
            return new Map(parents.map(({ id, label }) => [id, {
              items: [{ id: `${id}1`, label }], total: 1,
            }]));
          },
          parent: (parents) => {
            calls.push(`parent:${parents.map(p => p.id).join(",")}`);
            return new Map(parents.map(({ id, label }) => [id, { id: id.slice(0, -1), label }]));
          },
        },
      },
    },
  });
  const context = { label: "example" };
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend, {
    limits,
    getContext: () => {
      calls.push("context");
      return context;
    },
  }));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  return { app, http, calls, local: createLocalClient(backend, context) };
}

test("list edges preserve arrays per parent and charge the full batch", async () => {
  const contract = graph({
    query: {
      todos: list(object({ id: string() }), { edges: { points: edge("points") } }),
      points: list(object({ text: string(), rank: number() })),
    },
  });
  const backend = implement(contract, {
    query: {
      todos: {
        root: () => [{ id: "a" }, { id: "b" }],
        edges: {
          points: () => new Map([["a", [1, 2, 3].map(rank => ({ text: `a${rank}`, rank }))]]),
        },
      },
      points: { root: () => [] },
    },
  });
  function appWithLimit(maxComplexity: number) {
    const app = new Hono();
    app.use("/valiql/*", valiqlMiddleware(backend, { limits: { maxComplexity } }));
    return app;
  }
  const app = appWithLimit(5);
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  for (const client of [createLocalClient(backend), http]) {
    const todos = await client.query.todos({ edges: { points: { fields: ["text"] } } });
    expect(todos.map(todo => todo.points)).toEqual([
      [{ text: "a1" }, { text: "a2" }, { text: "a3" }], [],
    ]);
  }
  expect((await appWithLimit(4).request("/valiql/todos?include=points")).status).toBe(400);
  expect((await app.request("/valiql/todos?include=points&limit[points]=1")).status).toBe(400);
});

test("terminal edges support projection, arguments and pagination without exposing a root", async () => {
  const Point = object({ note: string(), rank: number() });
  const contract = graph({
    query: {
      todos: list(object({ id: string() }), {
        byId: string(),
        edges: {
          bulletPoints: list(Point),
          recent: cursor(Point, { args: { rank: pipe(union([string(), number()]), transform(Number), number()) } }),
          title: single(string()),
          first: singleNullable(Point),
        },
      }),
    },
  });
  const todo = { id: "1" };
  const point = { note: "hello", rank: 1 };
  const backend = implement(contract, {
    query: {
      todos: {
        root: () => [todo],
        byId: () => todo,
        edges: {
          bulletPoints: parents => new Map(parents.map(({ id }) => [id, [point]])),
          recent: (_, { args, cursor }) => new Map([["1", {
            items: [{ ...point, rank: args.rank + cursor.limit }], nextCursor: null,
          }]]),
          title: () => new Map([["1", "demo"]]),
          first: () => new Map(),
        },
      },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  for (const client of [createLocalClient(backend), http]) {
    expect(Object.keys(client.query)).toEqual(["todos"]);
    const result = await client.query.todos.byId("1", { edges: {
      bulletPoints: { fields: ["note"] }, recent: { args: { rank: "2" }, cursor: { limit: 3 } },
      title: {}, first: {},
    } });
    expect(result.bulletPoints).toEqual([{ note: "hello" }]);
    expect(result.recent.items[0]?.rank).toBe(5);
    expect(result.title).toBe("demo");
    expect(result.first).toBeNull();
  }
  expect((await app.request("/valiql/bulletPoints")).status).toBe(404);
  for (const include of ["recent", "bulletPoints.child", "bulletPoints&fields[bulletPoints]=bad"]) {
    expect((await app.request(`/valiql/todos?include=${include}`)).status).toBe(400);
  }
});

test("edges inherit cursor and singleton shapes unless overridden", async () => {
  const contract = graph({
    viewer: single(object({ id: string() }), {
      edges: {
        recent: edge("events"),
        all: edge("events", list()),
        name: edge("name"),
        alias: edge("alias"),
      },
    }),
    events: cursor(string()),
    name: single(string()),
    alias: singleNullable(string()),
  });
  const backend = implement(contract, {
    viewer: {
      root: () => ({ id: "1" }),
      edges: {
        recent: (parents, { cursor }) => new Map(parents.map(({ id }) => [id, {
          items: [`${cursor.after}:${cursor.limit}`], nextCursor: "next",
        }])),
        all: () => new Map([["1", ["a", "b"]]]),
        name: () => new Map([["1", "Alex"]]),
        alias: () => new Map([["1", null]]),
      },
    },
    events: { root: () => ({ items: [], nextCursor: null }) },
    name: { root: () => "Alex" },
    alias: { root: () => null },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  for (const client of [createLocalClient(backend), http]) {
    const viewer = await client.query.viewer({
      edges: { recent: { cursor: { after: "a", limit: 1 } }, all: {}, name: {}, alias: {} },
    });
    expect(viewer.recent.items).toEqual(["a:1"]);
    expect(viewer.recent.nextCursor).toBe("next");
    expect(viewer.all).toEqual(["a", "b"]);
    expect(viewer.name).toBe("Alex");
    expect(viewer.alias).toBeNull();
  }
});

test("local and HTTP queries batch across pages and preserve projected types", async () => {
  const { local, http, calls } = setup();
  for (const client of [local, http]) {
    const result = await client.query.nodes({
      fields: ["label"],
      edges: { children: { fields: [], edges: { parent: { fields: ["id"] } } } },
    });
    expect(result.items.map(item => item.children.items[0]?.parent.id)).toEqual(["a", "b"]);
    expect(result.items[0]).toEqual({
      label: "example", children: { total: 1, items: [{ parent: { id: "a" } }] },
    });
  }
  expect(calls).toEqual([
    "root:20", "children:20:0", "parent:a1,b1",
    "context", "root:20", "children:20:0", "parent:a1,b1",
  ]);
});

test("local lookups take context, skip undefined edges and report missing items", async () => {
  const { local } = setup();
  expect(await local.query.nodes.byId("a", { edges: { parent: undefined } }))
    .toEqual({ id: "a", label: "example" });
  await expect(local.query.nodes.byId("missing")).rejects.toBeInstanceOf(NotFoundError);
});

test("local reads support flat graphs and transform output only once", async () => {
  const flat = graph({ counts: list(pipe(union([string(), number()]), transform(Number), number()), { byId: number() }) });
  const backend = implement(flat, { counts: { root: () => ["42"], byId: id => String(id) } });
  const local = createLocalClient(backend);
  expect(await local.query.counts()).toEqual([42]);
  expect(await local.query.counts.byId(7)).toBe(7);
});

test("HTTP lookups preserve encoded IDs and reject paths that change routes", async () => {
  const { http, calls } = setup();
  for (const id of ["", ".", ".."]) {
    await expect(http.query.nodes.byId(id)).rejects.toBeInstanceOf(InvalidRequestError);
  }
  expect(calls).toEqual([]);
  const id = "a/b ?#%";
  expect(await http.query.nodes.byId(id)).toEqual({ id, label: "example" });
});

test("a missing projected edge in a response fails the whole read", async () => {
  const client = createClient(contract, {
    baseUrl: "/valiql",
    fetch: () => Response.json({ items: [{ id: "a" }], nextCursor: null }),
  });
  await expect(client.query.nodes({ fields: ["id"], edges: { parent: {} } }))
    .rejects.toMatchObject({ code: "INVALID_RESPONSE", status: 200 });
});

test("malformed cursor metadata fails before item transforms run", async () => {
  let transforms = 0;
  const value = pipe(string(), transform(item => {
    transforms++;
    return item;
  }), string());
  const client = createClient(graph({ values: cursor(value) }), {
    baseUrl: "/valiql",
    fetch: () => Response.json({ items: ["example"], nextCursor: 42 }),
  });
  await expect(client.query.values()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  expect(transforms).toBe(0);
});

test("HTTP limits reject excessive selections before context or resolver work", async () => {
  const { app, calls } = setup({ maxDepth: 2, maxEdges: 2, maxPageSize: 4 });
  for (const query of [
    "include=children.children.parent",
    "include=children.parent,parent",
    "limit=5",
    "include=children&limit[children]=5",
    "include=",
    "limit=1&limit=2",
  ]) {
    const response = await app.request(`/valiql/nodes?${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_REQUEST" });
  }
  expect(calls).toEqual([]);
  const result = await app.request("/valiql/nodes?include=children,children.parent");
  expect(result.status).toBe(200);
  expect(calls).toEqual(["context", "root:4", "children:4:0", "parent:a1,b1"]);
});

test("invalid limits fail when mounting the middleware", () => {
  expect(() => setup({ maxDepth: -1 })).toThrow("maxDepth");
  expect(() => setup({ maxEdges: 1.5 })).toThrow("maxEdges");
  expect(() => setup({ maxPageSize: 0 })).toThrow("maxPageSize");
  expect(() => setup({ maxComplexity: 0 })).toThrow("maxComplexity");
  expect(() => setup({ maxItems: Number.MAX_SAFE_INTEGER + 1 })).toThrow("maxItems");
});

test("complexity includes sibling branches, nested limits and the root", async () => {
  // Two roots, each with a parent and three children who each have a parent: 2 * (1 + 1 + 3 * 2).
  const url = "/valiql/nodes?limit=2&include=parent,children.parent&limit[children]=3";
  const tooLarge = setup({ maxComplexity: 15 });
  const response = await tooLarge.app.request(url);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "INVALID_REQUEST" });
  expect(tooLarge.calls).toEqual([]);
  expect((await setup({ maxComplexity: 16 }).app.request(url)).status).toBe(200);
});

test("complexity accounts for default page sizes and safely rejects huge products", async () => {
  const { app, calls } = setup({ maxComplexity: 419, maxPageSize: Number.MAX_SAFE_INTEGER });
  expect((await app.request("/valiql/nodes?include=children")).status).toBe(400);
  const url = "/valiql/nodes?include=children&limit=9007199254740991&limit[children]=9007199254740991";
  expect((await app.request(url)).status).toBe(400);
  expect(calls).toEqual([]);
});

test("a request's item budget counts siblings together and stays local to that request", async () => {
  const { app } = setup({ maxItems: 5 });
  const responses = await Promise.all([
    app.request("/valiql/nodes?include=children,parent"),
    app.request("/valiql/nodes?include=children"),
    app.request("/valiql/nodes?include=parent"),
  ]);
  expect(responses.map(response => response.status)).toEqual([400, 200, 200]);
});

test("lookups charge one root and stop oversized batches before running descendants", async () => {
  const { app, calls } = setup({ maxItems: 1, maxComplexity: 3 });
  const response = await app.request("/valiql/nodes/a?include=children.parent&limit[children]=1");
  expect(response.status).toBe(400);
  expect(calls).toEqual(["context", "children:1:0"]);
  expect((await app.request("/valiql/nodes/a")).status).toBe(200);
});

test("a resolver cannot exceed its requested page size", async () => {
  const { app, calls } = setup();
  const response = await app.request("/valiql/nodes?limit=1&include=children");
  expect(response.status).toBe(400);
  expect(calls).toEqual(["context", "root:1"]);
});

test("HTTP requests snapshot mutable selections before calling fetch", async () => {
  const { http } = setup();
  const fields: ("id" | "label")[] = ["id"];
  const pending = http.query.nodes({ fields, edges: { parent: { fields } } });
  fields.push("label");
  const response = await pending;
  expect(response.items[0]).toEqual({ id: "a", parent: { id: "" } });
});

test("circular selections fail without calling fetch or a resolver", async () => {
  type RecursiveSelection = { edges?: { parent: RecursiveSelection } };
  const selection: RecursiveSelection = {};
  selection.edges = { parent: selection };
  const { http, local, calls } = setup();
  await expect(http.query.nodes(selection)).rejects.toBeInstanceOf(InvalidRequestError);
  await expect(local.query.nodes(selection)).rejects.toThrow("non-circular");
  expect(calls).toEqual([]);
});
