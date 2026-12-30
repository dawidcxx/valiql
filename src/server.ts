import type { GraphContract } from "./lib.js";

/** Placeholder: carries the shared contract; resolver enforcement is not implemented. */
export function implement<const Contract extends GraphContract>(
  contract: Contract,
) {
  return { contract };
}
