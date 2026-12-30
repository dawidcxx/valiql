import { expect, test } from "bun:test";
import { Hono } from "hono";
import * as v from "valibot";
import { createClient, createLocalClient } from "../src/client/index.js";
import { edge, graph, InvalidOperationError, list, page, single, validateGraph } from "../src/common/index.js";
import { valiqlMiddleware } from "../src/server/hono.js";
import { implement } from "../src/server/index.js";

const contract = graph({
  todos: list(v.string(), {
    args: {
      filter: v.nullable(v.picklist(["all", "completed", "uncompleted"])),
      ranks: v.nullable(v.array(v.number())),
    },
  }),
  viewer: single(v.object({ id: v.string() }), {
    edges: { todos: edge("todos"), recent: edge("todos", page()) },
  }),
  counts: list(v.number(), {
    byId: v.string(),
    args: {
      count: v.pipeAsync(v.union([v.string(), v.number()]), v.transformAsync(async value => Number(value)), v.number()),
    },
  }),
});

function setup() {
  const calls: string[] = [];
  const backend = implement(contract, {
    todos: {
      root: ({ args }) => {
        calls.push("todos");
        return [args.filter ?? "all", ...(args.ranks ?? []).map(String)];
      },
    },
    viewer: {
      root: () => {
        calls.push("viewer");
        return { id: "1" };
      },
      edges: {
        todos: (parents, { args }) => new Map(parents.map(({ id }) => [id, [args.filter ?? "all"]])),
        recent: (parents, { args, page }) => new Map(parents.map(({ id }) => [id, {
          items: [`${args.filter ?? "all"}:${page.limit}`], total: 1,
        }])),
      },
    },
    counts: { root: ({ args }) => [args.count + 1], byId: id => Number(id) },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  return { app, backend, calls, http, local: createLocalClient(backend) };
}

test("local and HTTP queries apply defaults, transforms and per-edge arguments", async () => {
  const { local, http } = setup();
  for (const client of [local, http]) {
    expect(await client.query.todos({ args: { filter: null, ranks: null } })).toEqual(["all"]);
    expect(await client.query.todos({ args: { filter: "completed", ranks: [3, 5] } }))
      .toEqual(["completed", "3", "5"]);
    expect(await client.query.counts({ args: { count: "42" } })).toEqual([43]);
    expect(await client.query.counts.byId("7")).toBe(7);
    const viewer = await client.query.viewer({ edges: {
      todos: { args: { filter: "uncompleted", ranks: null } },
      recent: { args: { filter: "completed", ranks: null }, page: { offset: 0, limit: 2 } },
    } });
    expect(viewer.todos).toEqual(["uncompleted"]);
    expect(viewer.recent.items).toEqual(["completed:2"]);
  }
});

test("HTTP accepts plain filters and rejects invalid arguments before resolving parents", async () => {
  const { app, calls } = setup();
  for (const path of [
    "todos?filter=bad", "todos?unknown=x", "todos?filter=all&filter=completed",
    "viewer?include=todos&filter[todos]=bad", "counts", "counts/7?count=1",
  ]) {
    expect((await app.request(`/valiql/${path}`)).status).toBe(400);
  }
  expect(calls).toEqual([]);
  expect(await (await app.request("/valiql/todos?filter=completed")).json()).toEqual(["completed"]);
});

test("multi-root operations validate all arguments before dispatch", async () => {
  const { backend, calls } = setup();
  await expect(backend.execute({
    todos: { args: { filter: null, ranks: null } },
    counts: { args: { count: "oops" } },
  }))
    .rejects.toBeInstanceOf(InvalidOperationError);
  expect(calls).toEqual([]);
  expect(() => validateGraph(graph({ bad: list(v.string(), { args: { limit: v.string() } }) }))).toThrow();
});
