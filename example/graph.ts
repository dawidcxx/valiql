import { literal, nullable, object, picklist, variant } from "valibot";
import { cursor, graph, list, mutation, node, page, singleNullable } from "valiql/common";
import { Author, CreateTodoError, CreateTodoInput, Todo, ToggleTodoError, ToggleTodoInput } from "./domain.js";

const todoArgs = { filter: nullable(picklist(["all", "completed", "uncompleted"])) };
const SavedTodo = object({ code: literal("OK"), ...Todo.entries });

export const contract = graph({
  nodes: {
    author: node(Author, { edges: { todos: page("todo", { args: todoArgs }) } }),
    todo: node(Todo, { edges: { author: singleNullable("author") } }),
  },
  query: {
    authors: list("author"),
    todos: cursor("todo", { args: todoArgs, byId: Todo.entries.id }),
    viewer: singleNullable("author"),
  },
  mutation: {
    todos: {
      create: mutation({ input: CreateTodoInput, output: variant("code", [SavedTodo, CreateTodoError]) }),
      toggle: mutation({ input: ToggleTodoInput, output: variant("code", [SavedTodo, ToggleTodoError]) }),
    },
  },
});
