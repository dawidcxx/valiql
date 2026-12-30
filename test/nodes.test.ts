import { expect, test } from "bun:test";
import { Hono } from "hono";
import * as v from "valibot";
import { createClient, createLocalClient } from "../src/client/index.js";
import { cursor, graph, list, node, page, single, singleNullable, validateGraph } from "../src/common/index.js";
import { valiqlMiddleware } from "../src/server/hono.js";
import { implement } from "../src/server/index.js";

const Todo = v.object({ id: v.string(), title: v.string() });
const Point = v.object({
  rank: v.pipe(v.union([v.string(), v.number()]), v.transform(Number), v.number()),
  note: v.string(),
});
const contract = graph({
  nodes: {
    todo: node(Todo, { edges: {
      points: list("point", { args: { language: v.picklist(["en", "de"]) } }),
      preview: page("point"),
    } }),
    point: node(Point, { key: row => row.rank, edges: { todo: single("todo") } }),
  },
  query: {
    todos: list("todo", { args: { key: v.string() }, byId: v.string() }),
    recent: cursor("todo"),
    current: singleNullable("todo"),
  },
});

function setup() {
  const calls: string[] = [];
  const todo = { id: "1", title: "Test" };
  const backend = implement(contract, {
    nodes: {
      todo: {
        points: (parents, { args }) => {
          calls.push(args.language);
          return new Map(parents.map(parent => [parent.id, [{ rank: "1", note: args.language }]]));
        },
        preview: (_, { page }) => new Map([["1", { items: [{ rank: "1", note: String(page.limit) }], total: 1 }]]),
      },
      point: { todo: parents => new Map(parents.map(parent => [parent.rank, todo])) },
    },
    query: {
      todos: {
        root: ({ args }) => args.key === "yes" ? [todo] : [],
        byId: id => id === todo.id ? todo : null,
      },
      recent: () => ({ items: [todo], nextCursor: null }),
      current: () => todo,
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  return { app, backend, calls, http, local: createLocalClient(backend) };
}

test("queries share node resolvers through private and cyclic relationships", async () => {
  const { local, http, calls } = setup();
  for (const client of [local, http]) {
    const edges = { points: { args: { language: "en" }, edges: { todo: { fields: ["title"] } } } } as const;
    const rows = await client.query.todos({ args: { key: "yes" }, fields: [], edges });
    expect(rows[0]?.points).toEqual([{ rank: 1, note: "en", todo: { title: "Test" } }]);
    const item = await client.query.todos.byId("1", { edges });
    expect(item.points[0]?.todo.title).toBe("Test");
    const recent = await client.query.recent({ edges });
    expect(recent.items[0]?.points).toEqual(item.points);
    const current = await client.query.current({ edges: { preview: { page: { limit: 3, offset: 0 } } } });
    expect(current?.preview.items[0]?.note).toBe("3");
  }
  expect(calls).toEqual(Array(6).fill("en"));
});

test("leaf nodes require no resolver and query names may overlap private node names", async () => {
  const graphWithLeaf = graph({
    nodes: {
      todo: node(Todo, { edges: { points: list("point") } }),
      point: node(Point),
    },
    query: { point: list("todo") },
  });
  const backend = implement(graphWithLeaf, {
    nodes: { todo: { points: () => new Map([["1", [{ rank: "3", note: "Third" }]]]) } },
    query: { point: () => [{ id: "1", title: "Test" }] },
  });
  expect(await backend.execute({ point: { fields: [], edges: { points: { fields: ["rank"] } } } }))
    .toEqual({ point: [{ points: [{ rank: 3 }] }] });
});

test("invalid node references and options fail when validating the graph", () => {
  // @ts-expect-error Unknown node.
  expect(() => validateGraph(graph({ nodes: {}, query: { todos: list("todo") } }))).toThrow("Unknown node");
  // @ts-expect-error Unknown private edge.
  expect(() => validateGraph(graph({ nodes: { todo: node(Todo, { edges: { points: list("point") } }) }, query: {} })))
    .toThrow("Unknown node");
  expect(() => validateGraph(graph({
    nodes: { todo: node(Todo) },
    query: { todos: list("todo", { args: { limit: v.number() } }) },
  }))).toThrow("reserved argument");
});

test("validates private node schemas and reference arguments even on unused cycles", () => {
  expect(() => validateGraph(graph({
    nodes: { private: node(v.object({ value: v.unknown() })) },
    query: {},
  }))).toThrow(/nodes\.private\.schema\.value.*unknown/);
  expect(() => validateGraph(graph({
    nodes: { todo: node(Todo, { edges: { related: list("todo", { args: { filter: v.optional(v.string()) } }) } }) },
    query: {},
  }))).toThrow(/nodes\.todo\.edges\.related\.args\.filter.*optional/);
});

test("only queries become routes, client methods and backend operations", async () => {
  const { app, backend, http } = setup();
  expect(Object.keys(http.query)).toEqual(["todos", "recent", "current"]);
  expect((await app.request("/valiql/point")).status).toBe(404);
  expect((await app.request("/valiql/current?include=points")).status).toBe(400);
  // @ts-expect-error Private nodes have no backend operation.
  await expect(backend.executeQuery("point", {})).rejects.toThrow("Unknown root");
});
