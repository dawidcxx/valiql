# ValiQL

Valibot-first contracts for graph APIs.

```sh
npm install valiql valibot
```

```ts
import { object, string } from "valibot";
import { graph, list, resource } from "valiql/common";
import { implement } from "valiql/server";
import { createClient } from "valiql/client";

const Author = object({ id: string(), name: string() });
const contract = graph({
  authors: resource(Author, { collection: list() }),
});

const server = implement(contract);
const client = createClient(contract);
```

`graph` defines the resource contract. The server and client are typed placeholders that carry the contract; they do not enforce implementations or send requests yet.

Run the Bun/Hono example:

```sh
bun install && bun run build
cd example && bun install && bun run dev
```

Local publishing instructions are in [AGENTS.md](AGENTS.md).
