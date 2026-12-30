import type { EdgeShape, RootDefinition } from "./contract.js";
import { isRecord } from "./objects.js";

export const defaultLimit = 20;

export type ReadKind = RootDefinition["kind"] | EdgeShape["kind"];
export type EdgesOf<Root extends RootDefinition> =
  "edges" extends keyof Root ? NonNullable<Root["edges"]> : {};

export type CursorArgs = { readonly after?: string | undefined; readonly limit: number };
export type PageArgs = { readonly offset: number; readonly limit: number };

export type CursorPage<Item> = {
  readonly items: readonly Item[];
  readonly nextCursor: string | null;
};

export type Page<Item> = {
  readonly items: readonly Item[];
  readonly total: number;
};

export type QueryResult<Kind extends ReadKind, Item> = {
  list: readonly Item[];
  cursor: CursorPage<Item>;
  page: Page<Item>;
  single: Item;
  singleNullable: Item | null;
}[Kind];

export type ItemSelection = {
  /** Omit to keep the full parsed DTO; pass [] to select only edges. */
  readonly fields?: readonly string[] | undefined;
  readonly edges?: Readonly<Record<string, Selection | undefined>> | undefined;
};

export type Selection = ItemSelection & {
  readonly args?: Readonly<Record<string, unknown>> | undefined;
  readonly cursor?: CursorArgs | undefined;
  readonly page?: PageArgs | undefined;
};

export type Operation = Readonly<Record<string, Selection>>;

export function selectedEdges<T>(edges?: Readonly<Record<string, T | undefined>>) {
  return Object.entries(edges ?? {}).filter((entry): entry is [string, T] => entry[1] !== undefined);
}

export type ResultGroup = {
  items: readonly unknown[];
  wrap(items: readonly unknown[]): unknown;
};

/** Validate the result envelope before parsing its items, preserving pagination metadata. */
export function unpack(kind: ReadKind, value: unknown): ResultGroup {
  switch (kind) {
    case "list":
      if (!Array.isArray(value)) throw new TypeError("Expected an array for a list result.");
      return { items: value, wrap: (items) => items };
    case "cursor": {
      if (!isRecord(value) || !Array.isArray(value.items) ||
        (value.nextCursor !== null && typeof value.nextCursor !== "string")) {
        throw new TypeError("Expected items and a nextCursor for a cursor result.");
      }
      const { items, nextCursor } = value;
      return { items, wrap: (projected) => ({ items: projected, nextCursor }) };
    }
    case "page": {
      if (!isRecord(value) || !Array.isArray(value.items) ||
        typeof value.total !== "number" || !Number.isSafeInteger(value.total) || value.total < 0) {
        throw new TypeError("Expected items and a non-negative integer total for a page result.");
      }
      const { items, total } = value;
      return { items, wrap: (projected) => ({ items: projected, total }) };
    }
    case "singleNullable":
    case "single":
      if (kind === "singleNullable" && value === null) return { items: [], wrap: () => null };
      return { items: [value], wrap: ([item]) => item };
  }
}
