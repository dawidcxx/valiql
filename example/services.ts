import * as v from "valibot";
import type { CursorArgs, PageArgs } from "valiql/common";
import { Author, Todo } from "./domain.js";
import type {
  CreateTodoError,
  CreateTodoInput,
  ToggleTodoError,
  ToggleTodoInput,
} from "./domain.js";

type AuthorId = Author["id"];

const ada = v.parse(Author, {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Ada",
});
const grace = v.parse(Author, {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Grace",
});
const initialTodo = v.parse(Todo, {
  id: "00000000-0000-4000-8000-000000000003",
  content: "Try valiql",
  completed: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  authorId: ada.id,
});

const authors = new Map([
  [ada.id, ada],
  [grace.id, grace],
]);
const todos = new Map<string, Todo>([[initialTodo.id, initialTodo]]);

function getAuthor(id: AuthorId | null) {
  return id === null ? null : authors.get(id) ?? null;
}

type TodoFilter = "all" | "completed" | "uncompleted";

function listTodos(filter: TodoFilter = "all") {
  return [...todos.values()].filter(todo => filter === "all" || todo.completed === (filter === "completed"));
}

export const authorsService = {
  list() {
    return [...authors.values()];
  },
  getById: getAuthor,
};

export const todosService = {
  list: listTodos,

  getById(id: Todo["id"]) {
    return todos.get(id) ?? null;
  },

  listPage({ after, limit }: CursorArgs, filter: TodoFilter) {
    const rows = listTodos(filter);
    let start = 0;
    if (after !== undefined) {
      const index = rows.findIndex(({ id }) => id === after);
      if (index === -1) {
        return { items: [], nextCursor: null };
      }
      start = index + 1;
    }

    const end = start + limit;
    const items = rows.slice(start, end);
    const nextCursor = end < rows.length ? items.at(-1)?.id : null;
    return { items, nextCursor: nextCursor ?? null };
  },

  listByAuthors(
    ids: readonly AuthorId[],
    { offset, limit }: PageArgs,
    filter: TodoFilter,
  ) {
    const byAuthor = new Map<AuthorId, Todo[]>(ids.map((id) => [id, []]));
    for (const todo of listTodos(filter)) {
      if (todo.authorId !== null) {
        byAuthor.get(todo.authorId)?.push(todo);
      }
    }

    return new Map([...byAuthor].map(([id, items]) => [id, {
      items: items.slice(offset, offset + limit),
      total: items.length,
    }]));
  },

  create({ content, authorId }: CreateTodoInput) {
    if (authorId !== null && getAuthor(authorId) === null) {
      return {
        code: "AUTHOR_NOT_FOUND",
        message: "Author not found",
        details: { id: authorId },
      } satisfies CreateTodoError;
    }

    const todo = v.parse(Todo, {
      id: crypto.randomUUID(),
      content,
      authorId,
      completed: false,
      createdAt: new Date(),
    });
    todos.set(todo.id, todo);
    return { code: "OK" as const, ...todo };
  },

  toggle({ id }: ToggleTodoInput) {
    const todo = todos.get(id);
    if (todo === undefined) {
      return {
        code: "TODO_NOT_FOUND",
        message: "Todo not found",
        details: { id },
      } satisfies ToggleTodoError;
    }
    const updated = { ...todo, completed: !todo.completed };
    todos.set(id, updated);
    return { code: "OK" as const, ...updated };
  },
};
