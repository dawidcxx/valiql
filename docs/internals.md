# ValiQL internals

## Public API

### What does `graph()` actually do?

`graph()` returns the object you passed in. Here's the whole
[runtime implementation](../src/common/builders.ts):

```ts
export function graph(contract: GraphContract) {
  return contract;
}
```

`node()` and `list()` have already built the entries by then. Here's a small contract
using the [example's Todo schema](../example/domain.ts):

```ts
import { graph, list, node } from "valiql/common";
import { Todo } from "./domain.js";

const definition = {
  nodes: { todo: node(Todo) },
  query: { todos: list("todo") },
};

const contract = graph(definition);

contract === definition; // true
contract.nodes.todo;     // { kind: "node", schema: Todo }
contract.query.todos;    // { kind: "list", node: "todo" }
```

Try changing `list("todo")` to `list("typo")`. The `list()` call is fine on its own.
TypeScript flags the mistake at `graph(definition)`, where it can finally check the name
against `nodes`.

The `graph()` overloads preserve the exact names and schemas. That's how TypeScript knows
`await client.query.todos()` gives you an array of todos. If you need the contract's type,
use `typeof contract`. Annotating it as `GraphContract` loses those details.

`validateGraph(contract)` checks the structure, references and Valibot schemas at runtime.
It returns the contract or throws a `TypeError`. The backend runs these checks
[at startup](#what-happens-at-startup) by default.

### Where does `GET /valiql/todos` come from?

Look for `todos: cursor("todo", …)` in the [full Todo contract](../example/graph.ts).

- `todos` is a **query**. Its name gives you `client.query.todos` and, with Hono,
  `GET /valiql/todos`.
- `"todo"` names a **node**. `node(Todo, { edges: … })` pairs a schema with the
  relationships you can follow. Here `author: singleNullable("author")` means a todo
  can have one author or none.

Rename the query to `recent` and the URL becomes `/valiql/recent`. Keep both queries
and they share the same [author resolver](#how-the-author-gets-attached), the function
that loads authors for a batch of todos.

The builders in `valiql/common` describe what each resolver should return:

| Declaration | Result |
| --- | --- |
| `list("todo")` | An array of todos |
| `single("todo")` | One todo |
| `singleNullable("todo")` | One todo or `null` |
| `cursor("todo")` | A `CursorPage`: `{ items, nextCursor }`. `null` marks the end. |
| `page("todo")` | A `Page`: `{ items, total }`. Only for edges, e.g. one page per author. |

Resolvers receive `CursorArgs` (`limit`, optional `after`) or `PageArgs` (`offset`, `limit`)
for pagination. Each query or edge can declare its own `args`, like the example's `filter`.

Two options deal with IDs:

- `byId: Todo.entries.id` on a `list` or `cursor` query adds `client.query.todos.byId(id)`.
- `key` on a node tells ValiQL how to match an edge result to its parent. It defaults
  to `parent => parent.id`. Only nodes with outgoing edges need a key, including
  nodes with a self-reference such as `entries: cursor("driveEntry")`. If the schema
  has no `id`, supply a `key` function returning a string, number or bigint. Distinct
  parents in the same batch need distinct keys: two folders named `photos` under
  different parents could share a batch, so prefer a full path or stable ID.

#### Can an edge belong to just one variant?

Yes. The named references `single`, `singleNullable`, `list`, `cursor` and `page`
accept `on` inside `node(..., { edges })`. Use one literal discriminator value from
the parent Valibot `variant`. `graph()` rejects `on` on public queries.

```ts
import { cursor, graph, list, node, single } from "valiql/common";
import * as v from "valibot";

const Entry = v.variant("type", [
  v.object({ type: v.literal("file"), id: v.string() }),
  v.object({ type: v.literal("dir"), id: v.string() }),
]);
const drive = graph({
  nodes: {
    link: node(v.string()),
    entry: node(Entry, { edges: {
      download: single("link", { on: "file" }),
      entries: cursor("entry", { on: "dir" }),
    } }),
  },
  query: { entries: list("entry") },
});
```

With `client.query.entries({ edges: { download: {}, entries: {} } })`, narrow
each result by `entry.type`. Files have `download: string`; directories have
`entries: CursorPage<…>`. The other property is absent. `Backend` narrows the
resolver parents the same way. An edge without `on` still applies to every row.

#### What if I pass `Todo` directly?

These three contracts expose the same query:

```ts
graph({ todos: list(Todo) });            // queries only
graph({ query: { todos: list(Todo) } }); // can also have a mutation group
graph({ nodes: { todo: node(Todo) }, query: { todos: list("todo") } });
```

`list(Todo)` produces a `RootField` with a `schema` property. `cursor`, `single` and
`singleNullable` also accept schemas. Without `nodes`, `key` and `edges` go on the query.

In this style, `edge("todos")` reuses the query's schema, arguments, edges and result
shape. `edge("todos", page())` changes the result to a page. That's why `page()`, `list()`,
`single()` and `singleNullable()` work with no arguments: they return just `{ kind }`.
An inline edge like `todos: list(Todo)` works if the relationship ends there.

### What goes into a mutation?

`mutation({ input, output })` stores two Valibot schemas alongside `kind: "mutation"`.
The input describes what the caller sends. The output covers everything the resolver
can return, including [a missing todo](#toggling-a-todo). You can declare `toggle` directly
under `mutation` or group it one level down as `mutation.todos.toggle`.

For a field that can hold arbitrary JSON, [`json()`](../src/common/schema.ts) gives you a
Valibot schema for `JsonValue`. It accepts nested plain objects, arrays, strings, finite
numbers, booleans and `null`. Dates, circular references and arrays with holes fail.

### Calling the backend directly

In `valiql/server`, `Backend` describes the resolvers you write.
[`implement(contract, resolvers)`](../src/server/implement.ts) returns an `ImplementedBackend`
with the contract and four methods. Pass `{ validate: false }` as the third argument
(`GraphValidationOptions`) to skip schema inspection.

The rest of the examples use the [Todo app's backend](../example/backend.ts). You can
run them together in a `.ts` file under `example/`. The ID below is deliberately missing.

```ts
import { backend } from "./backend.js";

const ctx = { viewerId: null };
const id = "00000000-0000-4000-8000-000000000099";

await backend.executeQuery("authors", {}, ctx);                  // Ada and Grace
await backend.execute({ authors: {}, viewer: {} }, ctx);         // { authors: [...], viewer: null }
await backend.executeById("todos", id, {}, ctx);                 // null
await backend.executeMutation(["todos", "toggle"], { id }, ctx); // { code: "TODO_NOT_FOUND", ... }
```

Each `{}` asks for all fields and no relationships. The selection types come from
`valiql/common`:

- `executeById` takes an `ItemSelection`: which `fields` and `edges` to include.
- `executeQuery` takes a `Selection`, which can also include arguments and pagination.
- `execute` takes an `Operation`: one selection per top-level query (a **root**). It
  checks every selection and parses the arguments before running the resolvers in parallel.

### HTTP and local clients

The [Hono example](../example/index.tsx) forwards `fetch` to `app.request`. That lets
us run the same query over HTTP and locally without opening a socket:

```ts
import { Hono } from "hono";
import { createClient, createLocalClient } from "valiql/client";
import { valiqlMiddleware } from "valiql/hono";

const app = new Hono();
app.use("/valiql/*", valiqlMiddleware(backend, {
  getContext: () => ({ viewerId: null }),
}));

const http = createClient(backend.contract, {
  baseUrl: "/valiql",
  fetch: (url, init) => app.request(url, init),
});
const local = createLocalClient(backend, ctx);

await http.query.authors();  // GET /valiql/authors
await local.query.authors(); // backend.executeQuery("authors", {}, ctx)
```

`createClient` returns an `HttpClient` when you give it a `baseUrl`. `HttpClientOptions`
also accepts `headers` and a custom `fetch`. The [dispatch chain](#dispatch-chain)
below follows a request through this client.

`valiqlMiddleware` routes GETs to queries and POSTs to mutations. Use `ValiqlMiddlewareOptions`
to change `basePath` (default `/valiql`), set `limits` ([`QueryLimits`](../src/server/limits.ts))
or map exceptions with `mapError`. Supply `getContext` if the backend needs a context.

`createLocalClient` returns a `LocalClient` that keeps the context you gave it.
If that context identifies a user, create one client per request.

#### Why does my client have no `query`?

- `createClient(contract, { executeMutation })` gives you a `Client` with `contract` and
  `mutation`. Your `MutationTransport` receives `(path, input)` and returns a promise.
  The client parses the result with the mutation's output schema.
- `createLocalClient({ contract, executeMutation })` works for a mutation-only backend that
  needs no context. It trusts the backend's parsed result.
- `createClient(contract)` and `implement(contract)` both return just `{ contract }`.

### Errors you can catch

Import the error classes from `valiql/common`. The backend throws `InvalidOperationError`
for a bad selection, ID or input. Hono translates that to `InvalidRequestError`.

The HTTP errors below extend `ValiqlError`. You can catch a specific class or read
`error.status`, `error.code`, `error.message` and `error.details`. `error.body` is the
`ValiqlErrorBody` sent over HTTP: `{ code, message, details? }`.

| Status | Class | Code |
| --- | --- | --- |
| 400 | `InvalidRequestError` | `INVALID_REQUEST` |
| 401 | `AuthenticationRequiredError` | `AUTHENTICATION_REQUIRED` |
| 401 | `AuthenticationFailedError` | `AUTHENTICATION_FAILED` |
| 403 | `AccessDeniedError` | `ACCESS_DENIED` |
| 404 | `NotFoundError` | `NOT_FOUND` |
| 409 | `ConflictError` | `CONFLICT` |
| 500 by default | `ServerError` | `INTERNAL_ERROR` |

## Dispatch chain

Let's use the [HTTP client above](#http-and-local-clients) to fetch up to five
unfinished todos and their authors:

```ts
const result = await http.query.todos({
  args: { filter: "uncompleted" },
  cursor: { limit: 5 },
  fields: ["content"],
  edges: { author: { fields: ["name"] } },
});
```

With the [sample data](../example/services.ts), `result` looks like this:

```js
{
  items: [{ content: "Try valiql", author: { name: "Ada" } }],
  nextCursor: null
}
```

How did we get Ada without asking for `authorId`? Put a breakpoint in
[`nodes.todo.author`](../example/backend.ts) and inspect `parents`. You'll see the
whole todo, including both IDs. **`fields` controls what goes back to the caller.**

### What happens at startup?

Before that first request, `implement()` does three things:

1. [`describeGraph`](../src/common/contract.ts) resolves names like `"todo"`.
   [`linkNodes`](../src/common/nodes.ts) creates every node before connecting any edges.
   That's how `author.todos` and `todo.author` can point back to each other.
2. [`validateContractSchemas`](../src/common/validate.ts) checks the Valibot schemas for every
   node, argument, lookup ID and mutation input and output. For example, two branches of a
   `variant("code", …)` with the same code would fail here.
3. [`bindResolvers`](../src/server/resolvers.ts) looks up the functions you supplied and
   stores them in maps. A missing resolver stops startup.

`validate` controls step 2. It's on by default in `implement()` and opt-in for
`createClient()` and `valiqlMiddleware()`. Turning it off leaves the checks on
individual requests and results in place.

If you're looking for a resolver, `query.authors` is a function. `query.todos` needs
two: `root` for the page and `byId` for a single todo. The edge lives at `nodes.todo.author`.
With schemas directly on queries, look under `query.todos.edges.author` instead. A flat
graph drops the `query.` prefix too.

### From `http.query.todos` to a GET request

[`createClient`](../src/client/client.ts) uses [`bindQueries`](../src/client/queries.ts)
to build a method for each query. Calling `http.query.todos` sends `"todos"` and the
selection through `planHttpRead` to [`planRead`](../src/common/selection.ts).
It checks `content` against the Todo schema, follows the `author` edge and checks `name`
against the Author schema. A typo here fails before `fetch` runs.

[`selectionParams`](../src/client/http-selection.ts) turns the plan into this URL
(shown unescaped). The client keeps the plan to check the response later.

```http
GET /valiql/todos?filter=uncompleted&fields=content&limit=5&fields[author]=name&include=author
```

String arguments like `filter` travel as written. Other values use `devalue` and a `:`
prefix on the parameter name.

### What Hono checks

Mutation POSTs require `Content-Type: application/json` or
`application/vnd.valiql.v1+json`. The middleware returns `415` for other media
types before reading the body or invoking the resolver. Browsers must preflight
cross-origin writes with either supported type.

Anyone can type that URL into a browser. [`valiqlMiddleware`](../src/server/hono.ts)
matches `todos` and [`readSelection`](../src/server/http-selection.ts) rebuilds the
selection, checking the fields, edges and pagination again.

Five todos with one author apiece cost `5 × (1 + 1) = 10`. Hono checks that estimate
against `maxComplexity` (default 10,000), along with `maxDepth` (5), `maxEdges` (32)
and `maxPageSize` (100). It checks `maxItems` (5,000) as the rows come in.

Once the request passes those initial checks, Hono calls `getContext` and then
`backend.executeQuery("todos", selection, context)`, passing the budget along internally.
A local client goes straight to `executeQuery` and skips the HTTP limits.

### How the author gets attached

[`executeQuery`](../src/server/implement.ts) builds the server's read plan. `parseArgs` fills
in omitted arguments with `null` and runs the argument schemas, including those on selected
edges. A bad filter stops the call here.

`QueryExecution.root` calls `query.todos.root`. Our resolver asks
[`todosService.listPage`](../example/services.ts) for five unfinished todos.

[`QueryExecution.batch`](../src/server/execution.ts) sets aside `nextCursor`, counts the
rows and parses each whole todo with Valibot. A bad `createdAt` would fail here even
though we only asked for `content`. Apply the limit in your database query: by the time
ValiQL counts the rows, you've already read them.

Now we hit the breakpoint. `resolveEdges` calls `nodes.todo.author` **once for the page**:

```ts
author: parents => new Map(
  parents.map(({ id, authorId }) => [id, authorsService.getById(authorId)])
)
```

`authorId` finds Ada. The key in the `Map` is the **todo's `id`**. If Ada wrote three
todos, the map has three entries pointing to her. If you supplied a custom `key` to
`node()`, use that same key here.

An empty page skips the resolver. A missing map entry gives us `null` here because the edge
uses `singleNullable`. A `list` gets `[]`, a paginated edge gets an empty page, and a
required `single` throws.

For `on`, [`linkNodes`](../src/common/nodes.ts) checks the tag and builds a
predicate using the parent variant's discriminator key. [`planRead`](../src/common/selection.ts)
keeps that predicate on the selected edge. `resolveEdges` batches matching parents
only, skips empty batches and restores the original positions before `project`
attaches results. Missing-result rules apply only to matching parents.

`batch` runs again for the authors. Once their names are ready, `project` keeps `content`
and attaches `author`. `restoreGroups` puts the items and `nextCursor` back together.

Try `fields: []` for just the author. Leave out `fields` for the whole todo.
Remove `edges.author` and the breakpoint never fires.

### Back on the client

The [HTTP client](../src/client/http.ts) asks for `application/vnd.valiql.v1+json`, which
uses [`devalue`](../src/common/http/wire.ts) to preserve values such as `Date`. For plain JSON,
[`decodeJson`](../src/common/http/json-codec.ts) uses the schema to restore dates, bigints,
maps and sets before Valibot runs.

[`QueryDecoder`](../src/client/queries.ts) uses the original plan to check the page size
and parse just `content` on each todo. It handles `author` separately, so even a strict
Todo schema works. A missing `author` property is an invalid response. An explicit
`author: null` is fine. [`ResultFor`](../src/common/selection-types.ts) is where TypeScript
works out that `author` can be `null`.

For variant edges, `QueryDecoder` applies the same predicate to the parsed DTO
before decoding selected children. `ResultFor` filters selected properties per
union member, including nested cursor items.

This second parse matters for Valibot transforms. A field transform like `n => n + 1`
runs once locally and twice over HTTP. Startup checks that you declared an output schema
and that the input accepts that type. It can't tell whether running a function twice is safe.

### Looking up one todo

`http.query.todos.byId(id)` sends `GET /valiql/todos/<id>`. Hono calls `executeById`,
which parses the ID and calls `query.todos.byId` directly, skipping `root`, the filter
and pagination. You can still select fields and edges. HTTP IDs travel as strings;
local calls accept the ID schema's input type.

Try the [missing ID from earlier](#calling-the-backend-directly). The backend returns
`null`. Hono turns that into a 404 and the HTTP client throws `NotFoundError`.
The local client throws the same error itself.

### Toggling a todo

Use that same ID in `http.mutation.todos.toggle({ id })` and the request succeeds.
Why does this one get a 200?

[`bindMutations`](../src/client/client.ts) turns `todos.toggle` into the path
`["todos", "toggle"]`. The client posts the input to `/valiql/mutations/todos/toggle`.
Hono decodes the body, gets the context and calls `executeMutation` with that path.

[`executeMutation`](../src/server/implement.ts) finds the resolver and its two schemas.
Our ID passes input validation because it's a valid UUID. The backend calls
[`todosService.toggle`](../example/services.ts) with the parsed input and `{ context }`.

The service **returns** `{ code: "TODO_NOT_FOUND", … }`. The backend checks it against
the [output schema](../example/graph.ts), which explicitly allows that result. Hono
sends a 200 and the client parses the result with the same schema.

If the resolver **throws** `new NotFoundError()` instead, Hono sends a 404 and the client
rejects. Hono passes other application exceptions to `mapError`. An unmapped exception
becomes a generic 500. The [client](../src/common/errors.ts) uses the status and error code
to reconstruct the error class.

Two codes come from the client itself: `NETWORK_ERROR` means `fetch` failed;
`INVALID_RESPONSE` means the server sent a success response that the client couldn't
decode or validate.
