// Compile-time checks for contract definitions, resolver inputs and mutation paths.
import * as v from "valibot";
import { createClient, createLocalClient } from "../src/client/index.js";
import { edge, graph, list, mutation, node, single } from "../src/common/index.js";
import { implement, type ImplementedBackend } from "../src/server/index.js";

const Count = v.pipe(v.union([v.string(), v.number()]), v.transform(Number), v.number());
const Item = v.object({ id: Count, label: v.string() });
// @ts-expect-error Unknown node in a query.
graph({ nodes: { item: node(Item) }, query: { items: list("missing") } });
// @ts-expect-error Unknown node in an edge.
graph({ nodes: { item: node(Item, { edges: { child: single("missing") } }) }, query: {} });
// @ts-expect-error Node edges cannot shadow data fields.
graph({ nodes: { item: node(Item, { edges: { label: single("item") } }) }, query: {} });
const named = createClient(graph({
  nodes: { item: node(Item, { edges: { children: list("other", { args: { count: Count } }) } }), other: node(Item) },
  query: { items: list("item") },
}), { baseUrl: "/api" });
// @ts-expect-error A node alone is private.
named.query.other();
// @ts-expect-error Reference arguments remain mandatory.
named.query.items({ edges: { children: {} } });
const selected = await named.query.items({ edges: { children: { args: { count: "1" }, fields: ["id"] } } });
selected[0]!.children[0]!.id satisfies number;
// @ts-expect-error Projected out.
selected[0]!.children[0]!.label;

const Summary = v.object({ day: Count });
const terminal = createClient(graph({
  items: list(Item, { edges: { days: list(Summary, { args: { count: Count } }) } }),
}), { baseUrl: "/api" });
// @ts-expect-error Terminal edges are not query roots.
terminal.query.days();
// @ts-expect-error Required arguments also apply to terminal edges.
terminal.query.items({ edges: { days: {} } });
// @ts-expect-error Invalid terminal projection.
terminal.query.items({ edges: { days: { args: { count: "1" }, fields: ["label"] } } });
const withDays = await terminal.query.items({ edges: { days: { args: { count: "1" } } } });
withDays[0]!.days[0]!.day satisfies number;
// @ts-expect-error A terminal edge cannot have children.
list(Item, { edges: { days: list(Item, { edges: { other: edge("items") } }) } });
// @ts-expect-error A terminal edge cannot expose a lookup.
list(Item, { edges: { days: list(Item, { byId: Count }) } });
const Branded = v.object({ id: v.pipe(v.string(), v.brand("ParentId")) });
const branded = graph({ rows: list(Branded, { edges: { related: edge("rows") } }) });
implement(branded, {
  rows: {
    root: () => [],
    // @ts-expect-error Plain strings cannot replace branded parent IDs.
    edges: { related: () => new Map([["unbranded", []]]) },
  },
});
// @ts-expect-error Parents with no id require an explicit key.
graph({ days: list(Summary, { edges: { related: edge("days") } }) });
// @ts-expect-error Keys must be stable scalar values.
list(Summary, { key: row => [row.day] });
const keyed = graph({
  days: list(Summary, {
    key: row => {
      // @ts-expect-error The key receives the parsed DTO.
      row.day satisfies string;
      return row.day;
    },
    edges: { related: edge("days"), other: edge("days") },
  }),
  items: list(Item, { edges: { related: edge("days") } }),
});
implement(keyed, {
  days: {
    root: () => [],
    edges: {
      related: () => new Map([[1, [{ day: "2" }]]]),
      // @ts-expect-error The custom key returns a number.
      other: () => new Map([["1", []]]),
    },
  },
  items: {
    root: () => [],
    // @ts-expect-error The parsed parent id is a number.
    edges: { related: () => new Map([["1", []]]) },
  },
});

const filtered = createClient(graph({
  items: list(Item, { args: { count: Count }, edges: { children: edge("items") } }),
  tags: list(v.string(), { args: { filter: v.nullable(v.picklist(["all", "new"])) } }),
}), { baseUrl: "/api" });
filtered.query.tags({ args: { filter: null } });
filtered.query.items({ args: { count: "1" } });
// @ts-expect-error Required args cannot be omitted.
filtered.query.items();
// @ts-expect-error Required arguments also apply to edges.
filtered.query.items({ args: { count: "1" }, edges: { children: {} } });
// @ts-expect-error Inputs outside the input schema are rejected.
filtered.query.items({ args: { count: true } });
// @ts-expect-error Unknown argument names are rejected even alongside valid ones.
filtered.query.tags({ args: { filter: "all", typo: "x" } });
// @ts-expect-error Only the declared filter values are accepted.
filtered.query.tags({ args: { filter: "other" } });

// @ts-expect-error Every relationship must target a declared root.
graph({ items: list(Item, { edges: { missing: edge("other", single()) } }) });
// @ts-expect-error The same checks apply to grouped graphs.
graph({ query: { items: list(Item, { edges: { missing: edge("other") } }) } });
// @ts-expect-error Relationships require an object parent.
graph({ items: list(v.string(), { edges: { parent: edge("items", single()) } }) });
// @ts-expect-error Misspelled options may not silently disable a lookup.
list(Item, { byId: Count, byID: Count });
// @ts-expect-error Only collections support byId.
single(Item, { byId: Count });
// @ts-expect-error Mutations accept only input and output.
mutation({ input: Count, output: Count, error: v.string() });
// @ts-expect-error Expected errors belong in the output union.
mutation({ input: Count, output: Count, errors: v.object({ code: v.string(), message: v.string() }) });

const contract = graph({
  query: {
    items: list(Item, { byId: Count, edges: { parent: edge("items", single()) } }),
    numbers: list(v.number(), { byId: v.number() }),
  },
  mutation: {
    update: mutation({
      input: Count,
      output: v.union([Count, v.object({ reason: v.literal("BAD") })]),
    }),
    group: {
      rename: mutation({ input: v.string(), output: v.string() }),
      remove: mutation({ input: v.number(), output: v.null_() }),
      either: mutation({ input: v.union([v.number(), v.string()]), output: v.boolean() }),
    },
  },
});

const backend = implement(contract, {
  query: {
    items: {
      root: () => [{ id: "1", label: "one" }],
      byId: id => {
        id satisfies number;
        return { id: String(id), label: "one" };
      },
      edges: {
        parent: parents => new Map(parents.map(({ id, label }) => [id, { id: id.toFixed(), label }])),
      },
    },
    numbers: { root: () => [1], byId: id => id },
  },
  mutation: {
    update: value => value < 0 ? { reason: "BAD" } : value.toFixed(),
    group: {
      rename: data => data,
      remove: () => null,
      either: input => Boolean(input),
    },
  },
});
const local = createLocalClient(backend);
const http = createClient(contract, { baseUrl: "/" });
(await local.query.numbers.byId(1)) satisfies number;
// @ts-expect-error HTTP IDs must accept strings.
http.query.numbers.byId;
// @ts-expect-error Lookup input must be in the schema's input type.
backend.executeById("items", true, {});
declare const collection: "items" | "numbers";
// @ts-expect-error This ID only works for one of the possible roots.
backend.executeById(collection, true, {});

const item = await http.query.items.byId("1", { edges: { parent: { fields: ["id"] } } });
item.id satisfies number;
item.parent.id satisfies number;
// @ts-expect-error The client accepts the mutation input schema's input.
http.mutation.update(true);
// @ts-expect-error A write requires a declared path.
backend.executeMutation(["group", "unknown"], "x");
// @ts-expect-error Inputs are tied to the exact path.
backend.executeMutation(["group", "rename"], 1);
await backend.executeMutation(["group", "either"], "text");
await backend.executeMutation(["group", "either"], 1);
declare const incompatible: readonly ["group", "remove" | "rename"];
// @ts-expect-error A dynamic path requires an input accepted by all possibilities.
backend.executeMutation(incompatible, "name");
declare const compatible: readonly ["update"] | readonly ["group", "rename"];
const result = await backend.executeMutation(compatible, "1");
// @ts-expect-error Only "update" declares an error, but the path may select it.
result satisfies string | number;
if (typeof result === "object") result.reason satisfies "BAD";
else result satisfies string | number;

declare const contextual: ImplementedBackend<typeof contract, { user: string }>;
// @ts-expect-error A mutation-only client cannot silently drop required context.
createLocalClient(contextual);
// @ts-expect-error Direct mutations also require the request context.
contextual.executeMutation(["update"], "1");
