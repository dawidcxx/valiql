import type { GenericSchema, GenericSchemaAsync } from "valibot";

export type GraphContract = Readonly<Record<string, unknown>>;

export type ResourceSchema = GenericSchema | GenericSchemaAsync;

export type ResourceOptions<Target extends string = string> = {
  readonly collection: { readonly kind: "list" | "cursor" };
  readonly edges?: Readonly<Record<string, EdgeDefinition<Target>>>;
};

export type EdgeShape = { readonly kind: "page" | "nullableOne" };

export type EdgeDefinition<Target extends string = string> = {
  readonly target: Target;
  readonly shape: EdgeShape;
};

export type ResourceDefinition<Target extends string = string> =
  ResourceOptions<Target> & { readonly schema: ResourceSchema };
