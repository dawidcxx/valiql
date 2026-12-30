// Checked by tsc only. No resolvers or HTTP server are needed.
import { createClient, createLocalClient } from "../src/client/index.js";
import { valiqlMiddleware } from "../src/server/hono.js";
import type { ImplementedBackend } from "../src/server/index.js";
import { contract, type RequestContext } from "./contract.js";
import { number, object, pipe, string, transform, union } from "valibot";
import { graph, list, single } from "../src/common/index.js";

declare const backend: ImplementedBackend<typeof contract, RequestContext>;
const context = { label: "example" };

// @ts-expect-error This backend needs a context.
createLocalClient(backend);
// @ts-expect-error Invalid context type.
createLocalClient(backend, { label: 123 });
// @ts-expect-error Middleware must also supply this backend's context.
valiqlMiddleware(backend);
// @ts-expect-error The context factory must match the backend.
valiqlMiddleware(backend, { getContext: () => ({ label: 123 }) });
const incompatible = { ...backend, executeQuery: async (name: number) => name };
// @ts-expect-error Query dispatch must accept the contract's root names.
valiqlMiddleware(incompatible, { getContext: () => context });

const local = createLocalClient(backend, context);
const http = createClient(contract, { baseUrl: "/valiql" });
declare const maybeParent: {} | undefined;
declare const maybeEdges: { parent: { fields: readonly ["label"] } } | undefined;
declare const dynamicField: "id" | "label";
const fields: ("id" | "label")[] = ["id"];
for (const client of [local, http]) {
  const result = await client.query.nodes({
    fields: ["label"],
    edges: { children: { fields: [], edges: { parent: { fields: ["id"] } } } },
  });
  const node = result.items[0]!;
  node.label satisfies string;
  node.children.items[0]!.parent.id satisfies string;
  // @ts-expect-error Only the projected fields exist on the result.
  node.id;
  // @ts-expect-error Nested projections are checked too.
  node.children.items[0]!.parent.label;
  // @ts-expect-error A lookup only accepts IDs allowed by the contract.
  client.query.nodes.byId(123);
  // @ts-expect-error Unknown relationships must be rejected even alongside valid ones.
  client.query.nodes({ edges: { parent: {}, sibling: {} } });

  const dynamic = await client.query.nodes({ fields, edges: { parent: maybeParent } });
  // Both the dynamic fields and the entire relationship may be absent.
  ({}) satisfies typeof dynamic.items[number];
  dynamic.items[0]!.label satisfies string | undefined;
  dynamic.items[0]!.parent?.id satisfies string | undefined;
  // @ts-expect-error An array does not guarantee that any particular field is present.
  dynamic.items[0]!.label.toUpperCase();
  // @ts-expect-error A conditional relationship may be omitted.
  dynamic.items[0]!.parent.id;
  const one = await client.query.nodes.byId("a", { fields: [dynamicField] });
  // @ts-expect-error A union in one slot selects one field, not both.
  one.label.toUpperCase();
  const mixed = await client.query.nodes.byId("a", { fields: ["id", dynamicField] });
  mixed.id satisfies string;
  // @ts-expect-error A fixed part of the tuple doesn't guarantee a second field.
  mixed.label.toUpperCase();
  const spread = await client.query.nodes.byId("a", { fields: ["id", ...fields] });
  spread.id satisfies string;
  // @ts-expect-error An array spread cannot guarantee label.
  spread.label.toUpperCase();
  const omitted = await client.query.nodes.byId("a", { edges: undefined });
  omitted.label satisfies string;
  const optionalEdges = await client.query.nodes.byId("a", { edges: maybeEdges });
  // @ts-expect-error The entire edge selection may be absent.
  optionalEdges.parent.label;
  const optionalFields = await client.query.nodes.byId("a", {
    fields: Math.random() > 0.5 ? ["id"] : undefined,
  });
  optionalFields.id satisfies string;
  // @ts-expect-error The projected branch only contains id.
  optionalFields.label;
  // @ts-expect-error Lookup does not accept root pagination.
  client.query.nodes.byId("a", { fields: ["id"], cursor: { limit: 1 } });
  // @ts-expect-error Selection typos next to valid keys should still be caught.
  client.query.nodes({ fields: ["id"], edegs: {} });
  // @ts-expect-error Unknown pagination keys are rejected.
  client.query.nodes({ cursor: { limit: 1, offset: 2 } });
  // @ts-expect-error Nested edges must use the pagination kind they declare.
  client.query.nodes({ edges: { children: { fields: ["id"], cursor: { limit: 1 } } } });
  // @ts-expect-error Fields must exist.
  client.query.nodes({ fields: ["id", "other"] });
}

const direct = await backend.executeQuery("nodes", { fields: ["label"] }, context);
direct.items[0]!.label satisfies string;
// @ts-expect-error Direct reads also project their result.
direct.items[0]!.id;
const lookup = await backend.executeById("nodes", "id", { fields: ["id"] }, context);
lookup?.id satisfies string | undefined;
// @ts-expect-error Direct lookups can miss.
lookup.id;
// @ts-expect-error A direct lookup still validates the ID type.
backend.executeById("nodes", 123, {}, context);
// @ts-expect-error Unknown fields inside relationships.
backend.executeQuery("nodes", { edges: { parent: { fields: ["invalid"] } } }, context);
const multiple = await backend.execute({ nodes: { fields, edges: { parent: { fields: ["id"] } } } }, context);
multiple.nodes.items[0]!.parent.id satisfies string;
// @ts-expect-error Dynamic field arrays make the selected fields optional.
multiple.nodes.items[0]!.label.toUpperCase();
// @ts-expect-error Roots must exist in the contract.
backend.execute({ nodes: {}, extra: {} }, context);
// @ts-expect-error Multi-root operations must select a root.
backend.execute({}, context);

const other = createClient(graph({
  values: list(number()),
  mapped: single(pipe(
    union([object({ id: string() }), string()]),
    transform(dto => typeof dto === "string" ? dto : dto.id),
    string(),
  )),
}), { baseUrl: "/" });
// @ts-expect-error A scalar root has no projectable fields.
other.query.values({ fields: [] });
// @ts-expect-error Projection of an object pipeline is unsupported.
other.query.mapped({ fields: ["id"] });
// @ts-expect-error No lookup was declared.
other.query.values.byId("x");
// @ts-expect-error An edge map is an object even when the root has no relationships.
other.query.values({ edges: "first" });
