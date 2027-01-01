# valiql

valiql is a proof of concept for serving shared Valibot DTOs over a graph-shaped HTTP API. The contract drives the resolver and client types; there’s no code generation. Reads use resource URLs and can select relationships. Writes call named mutations.

## Where to start reading

1. [`builders.ts`](src/common/builders.ts) defines the typed contract builders. [`contract.ts`](src/common/contract.ts) resolves roots and edges, and [`validate.ts`](src/common/validate.ts) checks domain schemas.
2. [`server/index.ts`](src/server/index.ts) connects `implement()` to resolvers. Follow `executeQuery()` into [`execution.ts`](src/server/execution.ts) for batching and projection. HTTP requests enter through [`server/hono.ts`](src/server/hono.ts).
3. [`client/index.ts`](src/client/index.ts) builds local and HTTP clients. [`queries.ts`](src/client/queries.ts) binds query methods and decodes responses.

Both sides use [`common/selection.ts`](src/common/selection.ts) to plan reads and [`common/selection-types.ts`](src/common/selection-types.ts) to infer result types.

## Try it

Run `bun install` and `bun run build` at the repo root. In `example/`, run `bun install` and `bun run dev`. Open <http://localhost:3000>. The Todo app uses in-memory storage and exposes the same endpoints its forms use:

```sh
curl 'http://localhost:3000/valiql/todos?limit=5&fields=id,content&include=author&fields%5Bauthor%5D=name'
curl 'http://localhost:3000/valiql/todos?filter=uncompleted'
curl 'http://localhost:3000/valiql/authors?include=todos&limit%5Btodos%5D=1'
curl http://localhost:3000/valiql/todos/00000000-0000-4000-8000-000000000003
curl http://localhost:3000/valiql/viewer
curl --json '{"content":"Try the HTTP API","authorId":null}' http://localhost:3000/valiql/mutations/todos/create
curl --json '{"id":"00000000-0000-4000-8000-000000000003"}' http://localhost:3000/valiql/mutations/todos/toggle
```

In the example, [`graph.ts`](example/graph.ts) defines the contract, [`backend.ts`](example/backend.ts) binds resolvers, and [`services.ts`](example/services.ts) owns the data. To exercise request context, add `-H 'X-Demo-Viewer: 00000000-0000-4000-8000-000000000001'` to the `/viewer` request. The demo header selects a viewer; it does not authenticate anyone.

## Define a contract

```sh
npm install valiql valibot
```

```ts
import { boolean, literal, object, string, variant } from "valibot";
import { graph, list, mutation, node } from "valiql/common";

const Todo = object({ id: string(), completed: boolean() });
const SavedTodo = object({ code: literal("OK"), ...Todo.entries });
const ToggleTodoError = object({ code: literal("TODO_NOT_FOUND"), message: string() });
const contract = graph({
  nodes: { todo: node(Todo) },
  query: {
    todos: list("todo", { byId: string() }),
  },
  mutation: {
    todos: {
      toggle: mutation({
        input: object({ id: string() }),
        output: variant("code", [SavedTodo, ToggleTodoError]),
      }),
    },
  },
});
```

### Nodes and public queries

Declare each DTO and its relationships once in `nodes`. Only `query` entries create public read routes and client methods. Several queries can return the same node with different arguments and pagination:

```ts
const contract = graph({
  nodes: {
    todo: node(Todo, {
      edges: { bulletPoints: list("bulletPoint") },
    }),
    bulletPoint: node(TodoBulletpoint),
  },
  query: {
    todos: list("todo"),
    recentTodos: cursor("todo"),
  },
});
```

Both queries share the `nodes.todo.bulletPoints` batch resolver. `GET /todos?include=bulletPoints` loads the points; `GET /bulletPoint` returns `404`. Private nodes can have edges of their own, including references back to their parents. Clients choose how far to traverse. Apply authorization in each resolver, including edges.

Use `list("name")`, `cursor("name")`, `single("name")`, or `singleNullable("name")` on queries and edges. Edges also support `page("name")` for offset pagination. Each reference owns its arguments. `byId` belongs to a collection query; `key` belongs to the parent node.

Existing graphs without a `nodes` section still accept schema-based queries such as `list(Todo)`, inline terminal edges such as `list(TodoBulletpoint)`, and `edge("queryName")` references that inherit a query's shape and arguments. These graphs keep their original `query.todos.root` and `query.todos.edges` resolver paths.

### Query arguments

Declare a Valibot schema for each argument. The client accepts schema inputs. Resolvers receive validated outputs. Use a nullable argument when the resolver can supply a default.

```ts
import { nullable, picklist } from "valibot";
import { graph, list, node } from "valiql/common";

const contract = graph({
  nodes: { todo: node(Todo) },
  query: {
    todos: list("todo", {
      args: { filter: nullable(picklist(["all", "completed", "uncompleted"])) },
    }),
  },
});
```

```ts
await client.query.todos({ args: { filter: null } });
await client.query.todos({ args: { filter: "completed" } });
```

The server fills omitted query parameters with `null` before validation. Apply defaults and filters before pagination, for example `todos: ({ args }) => todoService.list(args.filter ?? "all")`. To share filters between references, reuse the same `args` object, as in the [example graph](example/graph.ts). A `byId` lookup skips root arguments and still supports arguments on selected edges.

String arguments use ordinary query parameters: `?filter=completed` or `?include=todos&filter[todos]=completed`. The HTTP client encodes non-string values with `devalue` under a colon-prefixed key such as `:ranks`. For hand-written URLs, use string inputs and Valibot transformations. Argument names must start with a letter or underscore and contain only ASCII letters, digits, underscores or hyphens. `fields`, `include`, `limit`, `after`, `offset` and names inherited from `Object.prototype` are reserved.

## Implement and mount it

Pass matching resolver paths to `implement` from `valiql/server`. A named-node query takes a function, or `{ root, byId }` when it declares a lookup. Supply `nodes` resolvers only for nodes with outgoing edges. Resolvers return inputs to the shared Valibot schemas. valiql parses the full DTO before projecting fields.

```ts
import { implement } from "valiql/server";

const row = { id: "1", completed: false };
const backend = implement(contract, {
  query: {
    todos: {
      root: () => [row],
      byId: id => id === row.id ? row : null,
    },
  },
  mutation: {
    todos: {
      toggle: ({ id }) => {
        if (id !== row.id) return { code: "TODO_NOT_FOUND", message: "Todo not found" };
        row.completed = !row.completed;
        return { code: "OK", ...row };
      },
    },
  },
});
```

With Hono installed, mount the implemented backend:

```ts
import { Hono } from "hono";
import { valiqlMiddleware } from "valiql/hono";

const app = new Hono();
app.use("/valiql/*", valiqlMiddleware(backend));
```

`getContext` extracts request data once per operation and is required when the backend needs it. `mapError` can map application exceptions to `{ status, body: { code, message, details? } }`. Built-in errors such as `AccessDeniedError` have a standard HTTP status. Unmapped exceptions return a generic `500` body.

### Bound query work

The middleware applies these defaults to GET requests. Override any subset when mounting it:

```ts
app.use("/valiql/*", valiqlMiddleware(backend, {
  limits: {
    maxDepth: 5,
    maxEdges: 32,
    maxPageSize: 100,
    maxComplexity: 10_000,
    maxItems: 5_000,
  },
}));
```

- **Depth and edges** count the longest relationship path and all distinct paths, respectively. `include=author,author.todos` has depth 2 and selects two edges. Set either limit to zero to disable includes.
- **Page size** caps each cursor or offset page. An omitted limit defaults to 20 or the configured maximum, whichever is smaller. Each resolver must honor its limit.
- **Complexity** estimates rows before `getContext` or any resolver runs. Each row costs one plus the cost of all selected relationships. Ten todos with an author and up to three of that author's todos cost `10 × (1 + 1 + 3) = 50`. A lookup or singleton counts as one row. An unpaginated list starts at one row; valiql checks the cost again using its actual length before parsing or loading edges.
- **Items** counts actual rows across the whole request, including sibling batches and unpaginated lists. Empty pages and missing nullable items contribute zero. valiql checks each batch before parsing it or starting descendants.

Exceeding a limit returns `400`. These checks cannot cancel database work already running or limit how many rows a resolver fetches internally. Pass page sizes to your data store and prefer `cursor` for large collections. The [example mount](example/index.tsx) shows smaller limits.

### Batched edges

Each selected edge resolver receives the full parsed parents, including fields omitted from the response. Return a `Map` keyed by the parent's parsed `id`. For a list edge, each value is an array of children. For example, `resolveBulletpoints` can fetch all matching rows in one query and return `Map<Todo["id"], TodoBulletpoint[]>`:

```ts
const backend = implement(contract, {
  nodes: {
    todo: {
      bulletPoints: parents =>
        todosService.resolveBulletpoints(new Set(parents.map(parent => parent.id))),
    },
  },
  query: {
    todos: () => todosService.list(),
    recentTodos: ({ cursor }) => todosService.listPage(cursor),
  },
});
```

Map insertion order is irrelevant. Repeated parent keys share the same result. Missing entries produce `[]` for lists, `null` for nullable singles, `{ items: [], total: 0 }` for offset pages, or `{ items: [], nextCursor: null }` for cursor pages. A missing required single throws.

For parents without an `id`, supply a `key` function on the parent node. It can also override an existing `id`. Return a stable `string`, `number`, or `bigint` that uniquely identifies the parent. Use the same function when grouping results in your resolver.

```ts
dailySummary: node(DailySummary, {
  key: row => `${row.region}:${row.date}`,
  edges: { orders: list("order") },
}),
```

The key is independent of `byId` and is only evaluated on the server when resolving edges.

### Mutations

Mutations can sit directly under `mutation` or inside one namespace. valiql parses `input` before calling the resolver and validates its return value against `output`. The client receives the parsed value directly.

Include expected failures in the output schema. For object results, use a tagged variant such as `variant("code", [SavedTodo, ToggleTodoError])`. Each branch needs a distinct literal tag. Both branches use HTTP `200`. Invalid requests and thrown exceptions still reject the client call.

## Call it

The fetch client uses the same URLs as hand-written requests:

```ts
import { createClient } from "valiql/client";

const client = createClient(contract, { baseUrl: "http://localhost:3000/valiql" });
const todos = await client.query.todos({ fields: ["id", "completed"] });
const result = await client.mutation.todos.toggle({ id: "1" });
if (result.code === "OK") console.log(result.completed);
else console.error(result.message);
```

Use `byId: IdSchema` on a collection and supply a `byId` resolver to get `GET /<root>/<id>` and `client.query.<root>.byId(id)`. The schema parses a string from the URL. The HTTP client rejects empty IDs, `.` and `..` because URL normalization can change the route. A missing item is `404`; a nullable root such as `viewer` can return `200` with `null`.

### In-process calls

```ts
import { createLocalClient } from "valiql/client";

const local = createLocalClient(backend);
const ids = await local.query.todos({ fields: ["id"] });
const one = await backend.executeById("todos", "1", { fields: ["completed"] });
const rows = await backend.executeQuery("todos", { fields: ["id"] });
const operation = await backend.execute({ todos: { fields: ["id"] } });
// one: { completed: boolean } | null
// rows and operation.todos: readonly { id: string }[]
```

For a backend that requires context, call `createLocalClient(backend, context)` once per request. Local calls use the backend directly, so transformed values are parsed once, lookup IDs use the schema's input type, and middleware limits and error mapping don't apply. Both clients throw `NotFoundError` for a missing lookup. Local and direct backend reads default to a page size of 20 and an offset of 0 for offset pages.

### Selections and inferred results

Each GET reads one root. Use `include` for relationships, dot paths for nested edges, `fields[path]` to project their DTOs, and `limit[path]` or `offset[path]` for nested pages. Direct `execute` can read multiple roots. It validates the entire selection before starting any resolver.

Omit `fields` for the whole DTO or pass `[]` for relationships alone. Projections require an object schema without a root-level pipeline; field pipelines are supported. Literal tuples preserve the selected keys. A dynamic array may be empty, so its possible fields are optional. An edge selected conditionally with `undefined` is optional too. Use `as const` for reusable literal selections.

### Valibot and HTTP

The fetch client requests `application/vnd.valiql.v1+json` and uses it for mutation bodies. This format uses `devalue` to preserve values such as `Date`, `bigint`, `Map`, and `Set`. Functions, symbols and arbitrary class instances need conversion to supported values. Upgrade the client and middleware together.

`graph()` builds the contract. `implement(contract, resolvers)` checks the graph and its schemas once at startup. Use `validateGraph(contract)` from `valiql/common` for an explicit check, for example in a test. `createClient` and `valiqlMiddleware` also support `{ validate: true }` when you need a separate schema check. Passing `{ validate: false }` as the third argument to `implement` skips the schema check. These options leave request and response parsing in place.

- Use `nullable()` and `null` for missing values. Graph validation rejects `optional`, `nullish`, defaults, fallbacks and `undefined`. Both encoders reject `undefined` and sparse arrays.
- Use `variant` for object unions. Plain unions need distinguishable JSON representations. For example, a date and a string both travel as strings.
- Use edges for recursive graphs and `json()` from `valiql/common` for opaque JSON data. `lazy`, `custom`, `instance`, `unknown` and `any` cannot describe domain outputs. A coercion can start with `unknown()` or `any()` if it ends in a supported schema.

A transform must end with an explicit output schema, and its input schema must accept that output so the same graph schema can validate responses:

```ts
import { integer, number, pipe, string, transform, union } from "valibot";

const Count = pipe(union([string(), number()]), transform(Number), number(), integer());
// A resolver may return "41" or 41; client and server both parse it to 41.
```

The client parses HTTP and custom transport results with the original schemas. Transforms run again on the client, so keep them idempotent and ensure parsed values still satisfy any input checks. Type-only actions such as `brand` need no trailing schema.

Custom transports return domain values. In plain JSON, dates use ISO strings, bigints use decimal strings, maps use arrays of key-value pairs, and sets use arrays of values. The client decodes responses and the middleware decodes mutation inputs before validation. Date inputs also accept timestamps in milliseconds. Use finite numbers for plain JSON.

Run `bun test`, `bun run typecheck`, and `bun run build` at the repo root. Local publishing instructions are in [AGENTS.md](AGENTS.md).

## Releases

Pull requests and pushes to `main` run tests, typechecking, a build, and a package dry run. To release after the initial npm publication, run the **Prepare release** GitHub Actions workflow on `main` and choose a patch, minor, or major bump. It commits the version bump and dispatches **Publish to npm**, which repeats the checks, publishes using npm trusted publishing, and creates a GitHub Release. A stable version bump pushed directly to `main` also triggers publication.

The npm trusted publisher must allow direct publishing for owner `dawidcxx`, repository `valiql`, and workflow `publish.yml`, with no environment. npm requires the package to exist before that configuration can be added; `0.0.1` must be published separately. A new trusted publisher configuration expires unless it successfully publishes within two days.
