import type { GraphContract } from "./lib.js";

/** Placeholder: carries the shared contract; no requests are made. */
export function createClient<const Contract extends GraphContract>(
  contract: Contract,
) {
  return { contract };
}
