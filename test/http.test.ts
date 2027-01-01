import { expect, test } from "bun:test";
import { Hono } from "hono";
import { boolean, literal, number, object, pipe, string, transform, union, variant } from "valibot";
import { createClient, createLocalClient } from "../src/client/index.js";
import { edge, graph, list, mutation, NotFoundError, singleNullable, validateGraph } from "../src/common/index.js";
import { valiqlMiddleware } from "../src/server/hono.js";
import { implement } from "../src/server/index.js";

const Author = object({ id: string(), name: string() });
const Todo = object({ id: string(), completed: boolean() });
const contract = graph({
  query: {
    authors: list(Author),
    todos: list(Todo, {
      byId: string(),
      edges: { author: edge("authors", singleNullable()) },
    }),
  },
  mutation: {
    todos: {
      toggle: mutation({
        input: object({ id: string() }),
        output: variant("kind", [
          object({ kind: literal("todo"), id: string(), completed: boolean() }),
          object({ kind: literal("error"), code: literal("TODO_NOT_FOUND"), message: string() }),
        ]),
      }),
    },
  },
});

function setup() {
  const author = { id: "ada", name: "Ada" };
  const todo = { id: "example", completed: false };
  let listCalls = 0;
  const backend = implement(contract, {
    query: {
      authors: { root: () => [author] },
      todos: {
        root: () => {
          listCalls++;
          return [todo];
        },
        byId: (id) => id === todo.id ? todo : null,
        edges: { author: todos => new Map(todos.map(({ id }) => [id, author])) },
      },
    },
    mutation: {
      todos: {
        toggle: ({ id }) => {
          if (id !== todo.id) {
            return { kind: "error" as const, code: "TODO_NOT_FOUND" as const, message: "Todo not found" };
          }
          todo.completed = !todo.completed;
          return { kind: "todo" as const, ...todo };
        },
      },
    },
  });
  const app = new Hono();
  app.use("/valiql/*", valiqlMiddleware(backend));
  const client = createClient(contract, { baseUrl: "/valiql", fetch: (url, init) => app.request(url, init) });
  return { app, client, listCalls: () => listCalls };
}

test("validates field selections before running a resolver", async () => {
  const { app, listCalls } = setup();
  const response = await app.request("/valiql/todos?fields=typo");
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "INVALID_REQUEST" });
  expect(listCalls()).toBe(0);
});

test("rejects edges that would overwrite DTO fields", () => {
  expect(() => validateGraph(graph({
    authors: list(Author),
    // @ts-expect-error The same conflict must also fail when called from JavaScript.
    todos: list(Todo, { edges: { id: edge("authors", singleNullable()) } }),
  }))).toThrow("conflicts with a DTO field");
});

test("projects nested edges and skips omitted optional edges", async () => {
  const { client } = setup();
  expect(await client.query.todos({ fields: ["id"], edges: { author: undefined } })).toEqual([
    { id: "example" },
  ]);
  expect(await client.query.todos.byId("example", {
    fields: ["completed"],
    edges: { author: { fields: ["name"] } },
  })).toEqual({ completed: false, author: { name: "Ada" } });
  await expect(client.query.todos.byId("missing")).rejects.toBeInstanceOf(NotFoundError);
});

test("keeps business failures distinct from request errors", async () => {
  const { app, client } = setup();
  const wrongMethod = await app.request("/valiql/mutations/todos/toggle");
  expect(wrongMethod.status).toBe(405);
  expect(wrongMethod.headers.get("Allow")).toBe("POST");
  expect(await client.mutation.todos.toggle({ id: "missing" })).toEqual({
    kind: "error", code: "TODO_NOT_FOUND", message: "Todo not found",
  });
  expect(await client.mutation.todos.toggle({ id: "example" })).toEqual({
    kind: "todo", id: "example", completed: true,
  });
});

test("requires a JSON media type before dispatching mutations", async () => {
  const { app, client } = setup();
  const url = "/valiql/mutations/todos/toggle";
  const body = JSON.stringify({ id: "example" });
  for (const headers of [{}, { "Content-Type": "text/plain" }, { "Content-Type": "multipart/form-data" }]) {
    const response = await app.request(url, { method: "POST", headers, body });
    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
  }
  expect(await client.query.todos.byId("example", {})).toMatchObject({ completed: false });

  const response = await app.request(url, {
    method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ completed: true });
});

test("mutation output can use any union shape while thrown exceptions still reject", async () => {
  const contract = graph({ mutation: {
    save: mutation({ input: string(), output: union([boolean(), object({ reason: literal("duplicate") })]) }),
  } });
  const backend = implement(contract, { mutation: {
    save: value => {
      if (value === "forbidden") throw new NotFoundError();
      return value === "taken" ? { reason: "duplicate" } : true;
    },
  } });
  const app = new Hono();
  app.use("/api/*", valiqlMiddleware(backend, { basePath: "/api" }));
  const http = createClient(contract, { baseUrl: "/api", fetch: (url, init) => app.request(url, init) });
  for (const client of [http, createLocalClient(backend)]) {
    expect(await client.mutation.save("taken")).toEqual({ reason: "duplicate" });
    expect(await client.mutation.save("new")).toBe(true);
    await expect(client.mutation.save("forbidden")).rejects.toBeInstanceOf(NotFoundError);
  }
});

test("a local mutation returns the server's parsed output without re-parsing", async () => {
  const graphContract = graph({
    mutation: {
      count: mutation({
        input: string(),
        output: pipe(union([string(), number()]), transform(Number), number()),
      }),
    },
  });
  const backend = implement(graphContract, {
    mutation: { count: data => data },
  });
  expect(await createLocalClient(backend).mutation.count("2")).toBe(2);
});
