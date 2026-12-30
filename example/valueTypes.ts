import { date, pipe, string, transform, unknown, uuid } from "valibot";
import type { InferOutput } from "valibot";

export type Uuid = string & { type: "__Uuid"; };
export const Uuid = pipe(string(), uuid(), transform(it => it as Uuid));

export const JsDate = pipe(
    unknown(),
    transform((input) => {
        if (input instanceof Date) return input;
        if (typeof input === "string" || typeof input === "number") {
            const d = new Date(input);
            if (!isNaN(d.getTime())) return d;
        }
        return input; // pass invalid forward
    }),
    date(),
);
export type JsDate = InferOutput<typeof JsDate>;
