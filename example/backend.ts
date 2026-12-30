import { implement } from "valiql/server";
import type { Author } from "./domain.js";
import { contract } from "./graph.js";
import { authorsService, todosService } from "./services.js";

type RequestContext = { readonly viewerId: Author["id"] | null };

export const backend = implement<typeof contract, RequestContext>(contract, {
  nodes: {
    author: {
      todos: (parents, { page, args }) =>
        todosService.listByAuthors(parents.map(({ id }) => id), page, args.filter ?? "all"),
    },
    todo: {
      author: parents => new Map(parents.map(({ id, authorId }) => [id, authorsService.getById(authorId)])),
    },
  },
  query: {
    authors: authorsService.list,
    todos: {
      root: ({ cursor, args }) => todosService.listPage(cursor, args.filter ?? "all"),
      byId: todosService.getById,
    },
    viewer: ({ context }) => authorsService.getById(context.viewerId),
  },
  mutation: {
    todos: {
      create: todosService.create,
      toggle: todosService.toggle,
    },
  },
});
