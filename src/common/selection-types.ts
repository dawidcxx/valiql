// Shared by the client and direct backend calls. Runtime checks live in selection.ts.
import type { InferInput, InferOutput } from "valibot";
import type { ArgsSchema, EdgeDefinition, EdgeKind, EdgeTarget, RootContract, RootDefinition } from "./contract.js";
import type { CursorArgs, EdgesOf, PageArgs, QueryResult, ReadKind } from "./query.js";
import type { EdgeParent } from "./nodes.js";

type Dto<Root extends RootDefinition> = InferOutput<Root["schema"]>;

// Include a tuple in the contextual type so conditional array literals keep
// their positions. An array variable may still have any length.
type FieldNames<Key extends string> = readonly [] | readonly Key[];

/** A root pipeline can change the shape described by the original object entries. */
type FieldList<Root extends RootDefinition> =
  Root["schema"] extends { readonly pipe: unknown } ? never :
  Root["schema"] extends { readonly entries: infer Entries }
    ? FieldNames<Extract<keyof Entries & keyof Dto<Root>, string>>
    : never;

type Pagination<Kind extends ReadKind> =
  Kind extends "cursor" ? { readonly cursor?: CursorArgs | undefined } :
  Kind extends "page" ? { readonly page?: PageArgs | undefined } :
  {};

type EdgeSelection<Roots extends RootContract, Edge> = Edge extends EdgeDefinition
  ? SelectionFor<Roots, EdgeTarget<Roots, Edge>, EdgeKind<Roots, Edge>>
  : never;

type EdgeSelections<Roots extends RootContract, Root extends RootDefinition> = object & {
  readonly [Name in keyof EdgesOf<Root>]?: EdgeSelection<Roots, EdgesOf<Root>[Name]> | undefined;
};

type ArgumentsFor<Root, Input = InferInput<ArgsSchema<Root>>> =
  [ArgsSchema<Root>] extends [never] ? {} :
  {} extends Input ? { readonly args?: Input | undefined } : { readonly args: Input };

export type LookupSelection<Roots extends RootContract, Root extends RootDefinition> = {
  readonly fields?: FieldList<Root> | undefined;
  readonly edges?: EdgeSelections<Roots, Root> | undefined;
};

export type SelectionFor<
  Roots extends RootContract,
  Root extends RootDefinition,
  Kind extends ReadKind = Root["kind"],
> = Pagination<Kind> & ArgumentsFor<Root> & LookupSelection<Roots, Root>;

// Generic constraints allow extra properties. Check the keys the caller actually
// supplied, walking only those edges so that recursive contracts stay finite.
type CheckChildren<Children, Allowed> = {
  [Name in keyof Children]: Name extends keyof Allowed
    ? CheckSelection<Children[Name], NonNullable<Allowed[Name]>>
    : never;
};

type CheckOption<Key, Value, Allowed> =
  Key extends "edges" ? CheckChildren<Value, Allowed> :
  Key extends "cursor" | "page" | "args" ? { [K in keyof Value]: K extends keyof Allowed ? unknown : never } :
  unknown;

export type CheckSelection<Selected, Allowed> = {
  [Key in keyof Selected]: Key extends keyof Allowed
    ? CheckOption<Key, Selected[Key], NonNullable<Allowed[Key]>>
    : never;
};

/** An array can be empty, and a union in a tuple slot guarantees no single key. */
type SingleField<Field, Candidate = Field> = Candidate extends string
  ? [Field] extends [Candidate] ? Candidate : never
  : never;

// Only literal tuple positions guarantee a field, including in ["id", ...dynamic].
type GuaranteedFields<Fields extends readonly string[]> = {
  [Index in keyof Fields]: Index extends `${number}` ? SingleField<Fields[Index]> : never;
}[number];

type PickFields<Value, Fields> = Fields extends readonly string[]
  ? Pick<Value, GuaranteedFields<Fields> & keyof Value> &
    Partial<Pick<Value, Fields[number] & keyof Value>>
  : Value;

type Projection<Root extends RootDefinition, Selected> = "fields" extends keyof Selected
  ? PickFields<Dto<Root>, Selected["fields"]>
  : Dto<Root>;

type EdgeResult<Roots extends RootContract, Edge, Child> =
  Edge extends EdgeDefinition
    ? ResultFor<Roots, EdgeTarget<Roots, Edge>, NonNullable<Child>, EdgeKind<Roots, Edge>>
    : never;

// An undefined selection omits the key entirely. A selection that might be
// undefined produces an optional key, even if its own result can also be null.
type PresentChildren<Children> = {
  [Name in keyof Children as undefined extends Children[Name] ? never : Name]: Children[Name];
} & {
  [Name in keyof Children as Children[Name] extends undefined ? never :
    undefined extends Children[Name] ? Name : never]?: Children[Name];
};

type SelectedEdges<Roots extends RootContract, Root extends RootDefinition, Children> = {
  readonly [Name in keyof Children]:
    Name extends keyof EdgesOf<Root>
      ? EdgeResult<Roots, EdgesOf<Root>[Name], Children[Name]>
      : never;
};

type EdgeResults<Roots extends RootContract, Root extends RootDefinition, Children> =
  [Children] extends [undefined] ? unknown :
  keyof EdgesOf<Root> extends never ? unknown :
  undefined extends Children
    ? Partial<SelectedEdges<Roots, Root, PresentChildren<NonNullable<Children>>>>
    : SelectedEdges<Roots, Root, PresentChildren<Children>>;

type Relationships<Roots extends RootContract, Root extends RootDefinition, Selected> =
  "edges" extends keyof Selected ? EdgeResults<Roots, Root, Selected["edges"]> : unknown;

type VariantItem<Root extends RootDefinition, Relations, Row = Dto<Root>> =
  Row extends unknown ? Row & {
    [K in keyof Relations as K extends keyof EdgesOf<Root>
      ? Row extends EdgeParent<Root["schema"], EdgesOf<Root>[K]> ? K : never
      : never]: Relations[K];
  } : never;

type Item<Roots extends RootContract, Root extends RootDefinition, Selected> =
  Selected extends object
    ? Root["schema"] extends { type: "variant" }
      ? VariantItem<Root, Relationships<Roots, Root, Selected>>
      : Projection<Root, Selected> & Relationships<Roots, Root, Selected>
    : Dto<Root>;

export type ResultFor<
  Roots extends RootContract,
  Root extends RootDefinition,
  Selected,
  Kind extends ReadKind = Root["kind"],
> = QueryResult<Kind, Item<Roots, Root, Selected>>;

export type OperationFor<Roots extends RootContract> = {
  readonly [Name in keyof Roots]?: SelectionFor<Roots, Roots[Name]>;
};

export type CheckOperation<Roots extends RootContract, Input> = keyof Input extends never ? never : {
  [Name in keyof Input]: Name extends keyof Roots
    ? CheckSelection<Input[Name], SelectionFor<Roots, Roots[Name]>>
    : never;
};

export type OperationResult<Roots extends RootContract, Input> = {
  [Name in keyof Input]: Name extends keyof Roots
    ? ResultFor<Roots, Roots[Name], Input[Name]>
    : never;
};
