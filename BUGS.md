# ValiQL regression notes

The original reports concerned `0.0.1-dev.8` (`af4759f`). The [README](README.md#valibot-and-http) describes the current contract rules.

## 1. Custom transforms lost response validation — fixed

The old client derived a response schema and fell back to `unknown()` for unrecognized transformations. That allowed a response to bypass checks such as `minLength`.

The client now parses results with the declared schemas. `implement(contract, resolvers)` validates schemas by default; `validateGraph(contract)` runs the same check explicitly. `graph()` only constructs the contract. Client and middleware schema checks are opt-in.

Value-changing transforms need a trailing schema, and the input must accept the output. The check is structural. Schema authors must ensure that input refinements still pass and that running the transform again on the client is safe. Type-only actions (`brand`, `flavor`, `readonly`) and validation checks need no extra schema.

This date coercion is a supported example:

```ts
export const JsDate = pipe(
  unknown(),
  transform((input) => {
    if (input instanceof Date) return input;
    if (typeof input === "string" || typeof input === "number") {
      const d = new Date(input);
      if (!isNaN(d.getTime())) return d;
    }
    return input;
  }),
  date(),
);
```

Regression coverage: [serialization](test/serialization.test.ts) and [validation defaults](test/transports.test.ts).

## 2. Plain JSON and native responses disagreed — fixed

The server returned a parsed number while the plain JSON client expected a string. `pipe(string(), transform(Number), number())` fails graph validation. Use `pipe(union([string(), number()]), transform(Number), number())`.

HTTP and custom transports share the original Valibot schemas. Custom transports return parsed domain values. Built-in JSON decoding restores `Date`, `bigint`, `Map` and `Set` before validation on client responses and server mutation inputs. There is no codec registry or `resultMode` option.

Domain values use `null` for absence. Graph validation rejects `undefined`-carrying schemas, unsupported outputs, `lazy` and ambiguous unions. Use tagged variants for object unions, graph edges for recursion and `json()` for opaque JSON values. Both encoders reject `undefined`.

Regression coverage: [serialization](test/serialization.test.ts), [transports](test/transports.test.ts) and [private nodes](test/nodes.test.ts).

## 3. Resolvers can overfetch — accepted limitation

The middleware checks depth, edge count and estimated complexity before dispatch. Item counts and actual cost are known once a resolver returns. An over-budget batch stops further traversal, but the query may already have loaded those rows. Apply pagination in the data store.

See [query limits](README.md#bound-query-work) and [execution tests](test/execution.test.ts).
