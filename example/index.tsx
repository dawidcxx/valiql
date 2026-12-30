import { Hono } from "hono";
import { raw } from "hono/html";
import { safeParse } from "valibot";
import { createClient } from "valiql/client";
import { valiqlMiddleware } from "valiql/hono";
import { backend } from "./backend.js";
import { contract } from "./graph.js";
import { Uuid } from "./valueTypes.js";

const app = new Hono();

app.use("/valiql/*", valiqlMiddleware(backend, {
  limits: {
    maxDepth: 3,
    maxEdges: 8,
    maxPageSize: 50,
    maxComplexity: 1_000,
    maxItems: 500,
  },
  getContext: (c) => {
    const viewer = safeParse(Uuid, c.req.header("X-Demo-Viewer"));
    return { viewerId: viewer.success ? viewer.output : null };
  },
}));

const client = createClient(contract, {
  baseUrl: "/valiql",
  fetch: (url, init) => app.request(url, init),
});

app.get("/", async (c) => {
  const after = c.req.query("after");
  const [authors, todos] = await Promise.all([
    client.query.authors({ fields: ["id", "name"] }),
    client.query.todos({
      args: { filter: null },
      cursor: { limit: 20, after },
      fields: ["id", "content", "completed"],
      edges: { author: { fields: ["name"] } },
    }),
  ]);
  return c.html(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <link rel="icon" href="data:," />
        <title>valiql Todos</title>
      </head>
      <body>
        <h1>valiql Todos</h1>
        <form method="post" action="/valiql/mutations/todos/create" data-valiql>
          <label>
            Todo <input name="content" required />
          </label>{" "}
          <label>
            Author{" "}
            <select name="authorId">
              <option value="">Unassigned</option>
              {authors.map(({ id, name }) => (
                <option value={id}>{name}</option>
              ))}
            </select>
          </label>{" "}
          <button>Add</button>
        </form>
        <p id="mutation-error" role="alert"></p>
        <ul>
          {todos.items.map((todo) => (
            <li>
              <form method="post" action="/valiql/mutations/todos/toggle" data-valiql>
                <input type="hidden" name="id" value={todo.id} />
                <button>{todo.completed ? "Reopen" : "Complete"}</button>{" "}
                {todo.completed ? <s>{todo.content}</s> : todo.content}
                {" — "}
                {todo.author?.name ?? "Unassigned"}
              </form>
            </li>
          ))}
        </ul>
        <nav>
          {after !== undefined && <a href="/">First page</a>}{" "}
          {todos.nextCursor !== null && <a href={`/?after=${encodeURIComponent(todos.nextCursor)}`}>Next page</a>}
        </nav>
        <script>{raw(mutationScript)}</script>
      </body>
    </html>,
  );
});

const mutationScript = `
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.hasAttribute("data-valiql")) return;
  event.preventDefault();
  const button = form.querySelector("button");
  const error = document.getElementById("mutation-error");
  const input = Object.fromEntries(new FormData(form));
  if (input.authorId === "") input.authorId = null;
  button.disabled = true;
  error.textContent = "";
  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const result = await response.json();
    if (response.ok && result.code === "OK") {
      location.reload();
      return;
    }
    error.textContent = result.message ?? "Could not save the todo.";
  } catch {
    error.textContent = "Could not reach valiql.";
  } finally {
    button.disabled = false;
  }
});
`;

export default app;
