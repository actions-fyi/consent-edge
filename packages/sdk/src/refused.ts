/**
 * The typed refusal: what results when declaration code, or a write, may not run for the current
 * party (protocol §8).
 */
import type { EntitlementReason } from "@consentedge/schema";

/** Why something did not run. `ok` never appears here. */
export type RefusalReason = Exclude<EntitlementReason, "ok">;

/**
 * The code did not run, or the data was not written, because the current party is not entitled
 * to a declaration. It is a value, not an exception: a result that may be a refusal has to be
 * looked at before it can be used.
 */
export class Refused<D extends string = string> {
  /** The declaration that is not entitled. */
  readonly declaration: D;
  readonly reason: RefusalReason;
  /** For `dependency_not_entitled`: the dependency that is not entitled. */
  readonly dependency: string | undefined;

  constructor(declaration: D, reason: RefusalReason, dependency?: string) {
    this.declaration = declaration;
    this.reason = reason;
    this.dependency = dependency;
    Object.freeze(this);
  }
}

/** True for a {@link Refused}. Narrows a result to what ran. */
export function isRefused(value: unknown): value is Refused {
  return value instanceof Refused;
}
