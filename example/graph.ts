import { cursor, edge, graph, list, nullableOne, page, resource } from "valiql/common";
import { Author, Todo } from "./domain.js";

export const contract = graph({
  authors: resource(Author, {
    collection: list(),
    edges: { todos: edge("todos", page()) },
  }),
  todos: resource(Todo, {
    collection: cursor(),
    edges: { author: edge("authors", nullableOne()) },
  }),
});
