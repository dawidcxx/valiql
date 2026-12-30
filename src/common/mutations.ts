import type { InferInput, InferOutput } from "valibot";
import { isRecord } from "./objects.js";
import { isSchema, type ResourceSchema, type SharedInput } from "./schema.js";

export type MutationOptions = {
  readonly input: ResourceSchema;
  readonly output: ResourceSchema;
};

export type MutationDefinition = MutationOptions & { readonly kind: "mutation" };
type MutationGroup = Readonly<Record<string, MutationDefinition>>;
export type MutationTree = Readonly<Record<string, MutationDefinition | MutationGroup>>;

export type MutationsOf<Contract> =
  Contract extends { readonly mutation: infer Tree extends MutationTree } ? Tree : {};

export type MutationPath<Tree extends MutationTree> = {
  [Name in Extract<keyof Tree, string>]: Tree[Name] extends MutationDefinition
    ? readonly [Name]
    : readonly [Name, Extract<keyof Tree[Name], string>];
}[Extract<keyof Tree, string>];

type LeafAt<Group, Leaf> = Leaf extends keyof Group ? Extract<Group[Leaf], MutationDefinition> : never;

export type MutationAt<Tree extends MutationTree, Path> =
  Path extends readonly [infer Name extends keyof Tree] ? Extract<Tree[Name], MutationDefinition> :
  Path extends readonly [infer Name extends keyof Tree, infer Leaf] ? LeafAt<Tree[Name], Leaf> :
  never;

export type MutationInput<Tree extends MutationTree, Path> = SharedInput<MutationAt<Tree, Path>["input"]>;

export type MutationResolverResult<Definition extends MutationDefinition> = InferInput<Definition["output"]>;
export type MutationOutput<Definition extends MutationDefinition> = InferOutput<Definition["output"]>;

export function isMutation(value: unknown): value is MutationDefinition {
  return isRecord(value)
    && value.kind === "mutation"
    && isSchema(value.input)
    && isSchema(value.output)
    && !Object.hasOwn(value, "errors");
}

export function checkMutationTree(tree: unknown): asserts tree is MutationTree {
  if (!isRecord(tree)) throw new TypeError("Expected a group of mutations.");
  for (const [name, entry] of Object.entries(tree)) {
    if (isMutation(entry)) continue;
    if (!isRecord(entry)) throw new TypeError(`Invalid mutation or namespace "${name}".`);
    for (const [leaf, definition] of Object.entries(entry)) {
      if (!isMutation(definition)) {
        throw new TypeError(`Expected a mutation at "${name}.${leaf}".`);
      }
    }
  }
}
