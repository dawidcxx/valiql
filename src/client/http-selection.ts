import { InvalidRequestError } from "../common/errors.js";
import { childPath, parameter } from "../common/http/parameters.js";
import type { ReadPlan } from "../common/selection.js";
import { encodeInput } from "./http.js";

export function selectionParams(selection: ReadPlan) {
  const params = new URLSearchParams();
  const includes: string[] = [];
  write(selection, "");
  if (includes.length > 0) params.set("include", includes.join(","));
  return params;

  function write(node: ReadPlan, path: string) {
    for (const [name, value] of Object.entries(node.args ?? {})) {
      if (typeof value === "string") params.set(parameter(name, path), value);
      else params.set(parameter(`:${name}`, path), encodeInput(value, `Argument "${name}"`));
    }
    if (node.fields) {
      if (node.fields.some(name => !name || name.includes(","))) {
        throw new InvalidRequestError("HTTP field names must be nonempty and cannot contain commas.");
      }
      params.set(parameter("fields", path), node.fields.join(","));
    }
    const { cursor, page } = node.pagination;
    if (cursor) {
      params.set(parameter("limit", path), String(cursor.limit));
      if (cursor.after !== undefined) params.set(parameter("after", path), cursor.after);
    }
    if (page) {
      params.set(parameter("limit", path), String(page.limit));
      params.set(parameter("offset", path), String(page.offset));
    }
    for (const { name, plan } of node.edges) {
      if (!name || /[.,]/.test(name)) {
        throw new InvalidRequestError("HTTP edge names must be nonempty and cannot contain dots or commas.");
      }
      const nested = childPath(path, name);
      includes.push(nested);
      write(plan, nested);
    }
  }
}
