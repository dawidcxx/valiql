import type {
  EdgeShape,
  ResourceDefinition,
  ResourceOptions,
  ResourceSchema,
} from "./lib.js";

export type { GraphContract } from "./lib.js";

export function list() {
  return { kind: "list" } as const;
}

export function cursor() {
  return { kind: "cursor" } as const;
}

export function page() {
  return { kind: "page" } as const;
}

export function nullableOne() {
  return { kind: "nullableOne" } as const;
}

export function edge<const Target extends string, const Shape extends EdgeShape>(
  target: Target,
  shape: Shape,
) {
  return { target, shape } as const;
}

export function resource<
  const Schema extends ResourceSchema,
  const Options extends ResourceOptions,
>(
  schema: Schema,
  options: Options,
): Omit<Options, "schema"> & { readonly schema: Schema } {
  return { ...options, schema };
}

/** Defines a graph of Valibot resources and checks that every edge has a target. */
export function graph<
  const Resources extends Readonly<Record<string, ResourceDefinition>>,
>(
  resources: Resources &
    Readonly<Record<keyof Resources, ResourceDefinition<Extract<keyof Resources, string>>>>,
): Resources {
  for (const [resourceName, resource] of Object.entries(resources)) {
    for (const [edgeName, edge] of Object.entries(resource.edges ?? {})) {
      if (!Object.hasOwn(resources, edge.target)) {
        throw new TypeError(
          `Edge "${resourceName}.${edgeName}" targets unknown resource "${edge.target}".`,
        );
      }
    }
  }
  return resources;
}
