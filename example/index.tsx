import { Hono } from "hono";
import * as v from "valibot";
import { createClient } from "valiql/client";
import { implement } from "valiql/server";
import { contract } from "./graph.js";

const server = implement(contract);
const client = createClient(contract);

const ada = v.parse(contract.authors.schema, {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Ada",
});
const grace = v.parse(contract.authors.schema, {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Grace",
});
const initialTodo = v.parse(contract.todos.schema, {
  id: "00000000-0000-4000-8000-000000000003",
  content: "Try ValiQL",
  completed: false,
  createdAt: "2026-01-01T00:00:00Z",
  authorId: ada.id,
});

const authors = new Map([
  [ada.id, ada],
  [grace.id, grace],
]);
const todos = new Map<string, v.InferOutput<typeof contract.todos.schema>>([
  [initialTodo.id, initialTodo],
]);

const app = new Hono();

app.get("/", (c) =>
  c.html(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>ValiQL Todos</title>
      </head>
      <body>
        <h1>Todos</h1>
        <form method="post" action="/todos">
          <label>
            Todo <input name="content" required />
          </label>{" "}
          <label>
            Author{" "}
            <select name="authorId">
              <option value="">Unassigned</option>
              {[...authors.values()].map(({ id, name }) => (
                <option value={id}>{name}</option>
              ))}
            </select>
          </label>{" "}
          <button>Add</button>
        </form>
        <ul>
          {[...todos.values()].map((todo) => (
            <li>
              <form method="post" action={`/todos/${todo.id}/toggle`}>
                <button>{todo.completed ? "Reopen" : "Complete"}</button>{" "}
                {todo.completed ? <s>{todo.content}</s> : todo.content}
                {" — "}
                {todo.authorId === null
                  ? "Unassigned"
                  : authors.get(todo.authorId)?.name}
              </form>
            </li>
          ))}
        </ul>
        <footer>
          Shared entities: {Object.keys(client.contract).join(", ")}
        </footer>
      </body>
    </html>,
  ),
);

app.post("/todos", async (c) => {
  const { content, authorId } = await c.req.parseBody();
  const parsed = v.safeParse(server.contract.todos.schema, {
    id: crypto.randomUUID(),
    content: typeof content === "string" ? content.trim() : content,
    authorId: authorId || null,
    completed: false,
    createdAt: new Date(),
  });
  if (
    !parsed.success ||
    (parsed.output.authorId !== null && !authors.has(parsed.output.authorId))
  ) {
    return c.text("Invalid todo or author", 400);
  }
  todos.set(parsed.output.id, parsed.output);
  return c.redirect("/", 303);
});

app.post("/todos/:id/toggle", (c) => {
  const todo = todos.get(c.req.param("id"));
  if (!todo) return c.text("Todo not found", 404);
  todo.completed = !todo.completed;
  return c.redirect("/", 303);
});

export default app;
