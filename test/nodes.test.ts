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

test("a cursor edge can revisit the same node once per selected level", async () => {
  const UserDetails = v.object({ id: v.string() });
  const Drive = v.object({ id: v.string() });
  const name = v.pipe(v.string(), v.minLength(1), v.maxLength(32), v.brand("FolderName"));
  const DriveEntry = v.variant("type", [
    v.object({ type: v.literal("file"), name }),
    v.object({ type: v.literal("dir"), name }),
  ]);
  const nodes = {
    user: node(UserDetails),
    drive: node(Drive, { edges: { owner: single("user"), entries: cursor("driveEntry") } }),
    driveEntry: node(DriveEntry, { key: entry => entry.name, edges: { entries: cursor("driveEntry") } }),
  };
  validateGraph(graph({ nodes, query: { me: single("user") }, mutation: {} }));
  const tree = graph({ nodes, query: { drive: single("drive") } });
  const calls: string[] = [];
  const backend = implement(tree, {
    query: { drive: () => ({ id: "root" }) },
    nodes: {
      drive: {
        owner: () => new Map([["root", { id: "user" }]]),
        entries: () => new Map([["root", { items: [{ type: "dir", name: "a" }], nextCursor: null }]]),
      },
      driveEntry: {
        entries: parents => new Map(parents.map(({ name }) => {
          calls.push(name);
          const type = name === "a" ? "dir" : "file";
          return [name, { items: [{ type, name: name + "b" }], nextCursor: null }];
        })),
      },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(tree, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  for (const client of [createLocalClient(backend), http]) {
    const drive = await client.query.drive({
      edges: { entries: { edges: { entries: { edges: { entries: {} } } } } },
    });
    const leaf = drive.entries.items[0]!.entries.items[0]!.entries.items[0]!;
    expect(leaf).toEqual({ type: "file", name: v.parse(name, "abb") });
  }
  expect(calls).toEqual(["a", "ab", "a", "ab"]);
});

test("variant edges batch only matching parents and omit unrelated results", async () => {
  const Entry = v.variant("type", [
    v.strictObject({ type: v.literal("file"), id: v.string() }),
    v.strictObject({ type: v.literal("dir"), id: v.string() }),
  ]);
  const drive = graph({
    nodes: {
      entry: node(Entry, { edges: {
        download: single("link", { on: "file" }),
        entries: cursor("entry", { on: "dir" }),
      } }),
      link: node(v.string()),
    },
    query: { entries: list("entry") },
  });
  const calls: string[][] = [];
  const backend = implement(drive, {
    query: { entries: () => [{ type: "file", id: "1" }, { type: "dir", id: "2" }, { type: "file", id: "3" }] },
    nodes: {
      entry: {
        download: files => {
          calls.push(files.map(file => file.id));
          return new Map(files.map(file => {
            const type: "file" = file.type;
            return [file.id, `/${type}/${file.id}`];
          }));
        },
        entries: dirs => {
          calls.push(dirs.map(dir => dir.id));
          return new Map([["2", { items: [{ type: "file", id: "4" }], nextCursor: null }]]);
        },
      },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const http = createClient(drive, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  for (const client of [createLocalClient(backend), http]) {
    calls.length = 0;
    const rows = await client.query.entries({
      edges: { download: {}, entries: { edges: { download: {}, entries: {} } } },
    });
    expect(rows).toEqual([
      { type: "file", id: "1", download: "/file/1" },
      { type: "dir", id: "2", entries: {
        items: [{ type: "file", id: "4", download: "/file/4" }], nextCursor: null,
      } },
      { type: "file", id: "3", download: "/file/3" },
    ]);
    expect(calls).toEqual([["1", "3"], ["2"], ["4"]]);
    for (const row of rows) {
      if (row.type === "file") {
        expect(row.download).toBe(`/file/${row.id}`);
        // @ts-expect-error Files have no children.
        void row.entries;
      } else {
        expect(row.entries.items).toHaveLength(1);
        // @ts-expect-error Directories have no download.
        void row.download;
      }
    }
  }
  // @ts-expect-error Unknown discriminator value.
  const bad = node(Entry, { edges: { children: list("entry", { on: "folder" }) } });
  expect(() => validateGraph({ nodes: { entry: bad }, query: {} })).toThrow("Unknown parent variant");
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
