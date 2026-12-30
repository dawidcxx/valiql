import { boolean, literal, maxLength, minLength, nullable, object, pipe, string, trim } from "valibot";
import type { InferOutput } from "valibot";
import { JsDate, Uuid } from "./valueTypes.js";

export const Todo = object({
  id: Uuid,
  content: pipe(string(), minLength(1)),
  completed: boolean(),
  createdAt: JsDate,
  authorId: nullable(Uuid),
});
export type Todo = InferOutput<typeof Todo>;

export const Author = object({
  id: Uuid,
  name: pipe(string(), minLength(2), maxLength(255)),
});
export type Author = InferOutput<typeof Author>;

export const CreateTodoInput = object({
  content: pipe(string(), trim(), Todo.entries.content),
  authorId: Todo.entries.authorId,
});
export type CreateTodoInput = InferOutput<typeof CreateTodoInput>;

export const ToggleTodoInput = object({
  id: Todo.entries.id,
});
export type ToggleTodoInput = InferOutput<typeof ToggleTodoInput>;

export const CreateTodoError = object({
  code: literal("AUTHOR_NOT_FOUND"),
  message: string(),
  details: object({ id: Author.entries.id }),
});
export type CreateTodoError = InferOutput<typeof CreateTodoError>;

export const ToggleTodoError = object({
  code: literal("TODO_NOT_FOUND"),
  message: string(),
  details: object({ id: Todo.entries.id }),
});
export type ToggleTodoError = InferOutput<typeof ToggleTodoError>;
