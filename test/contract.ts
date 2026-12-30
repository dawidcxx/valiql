import { object, string } from "valibot";
import { cursor, edge, graph, page, single } from "../src/common/index.js";

export type RequestContext = { label: string };

const Node = object({ id: string(), label: string() });
export const contract = graph({
  query: {
    nodes: cursor(Node, {
      byId: string(),
      edges: { children: edge("nodes", page()), parent: edge("nodes", single()) },
    }),
  },
});
