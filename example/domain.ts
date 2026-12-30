import { boolean, maxLength, minLength, nullable, object, pipe, string } from "valibot";
import { JsDate, Uuid } from "./valueTypes.js";


export const Todo = object({
    id: Uuid,
    content: pipe(string(), minLength(1)),
    completed: boolean(),
    createdAt: JsDate,
    authorId: nullable(Uuid),
})

export const Author = object({
    id: Uuid,
    name: pipe(string(), minLength(2), maxLength(255))
})
