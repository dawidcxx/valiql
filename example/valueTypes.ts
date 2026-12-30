import { brand, date, pipe, string, uuid } from "valibot";
import type { InferOutput } from "valibot";

export const Uuid = pipe(string(), uuid(), brand("Uuid"));
export type Uuid = InferOutput<typeof Uuid>;

export const JsDate = date();
export type JsDate = InferOutput<typeof JsDate>;
