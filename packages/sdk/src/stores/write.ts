/**
 * What every write to a store goes through: refusals pass along, labels must be within the
 * reach of the store's declaration, and the current party must be entitled to it.
 */
import { decide } from "../decide.ts";
import { requireWithinReach } from "../declaration.ts";
import { isLabelled, reveal } from "../labelled.ts";
import { Refused } from "../refused.ts";
import type { Scope } from "../scope.ts";

/** A write that was carried out. */
export interface Written {
  /** Rows changed, or values written. */
  changes: number;
}

/** One value on its way into a store, with the declaration its place belongs to. */
export interface Outgoing {
  declaration: string;
  value: unknown;
}

/**
 * Checks values on their way into a store and opens them. A `Refused` among them is the answer.
 * A label outside the reach of the place's declaration throws a `LabelError`. If the current
 * party is not entitled to a declaration written to, the answer is a `Refused` and nothing is
 * written.
 */
export async function admit(
  scope: Scope,
  outgoing: readonly Outgoing[],
): Promise<unknown[] | Refused> {
  for (const { value } of outgoing) if (value instanceof Refused) return value;
  for (const { declaration, value } of outgoing) {
    if (isLabelled(value)) requireWithinReach(scope, declaration, value.labels);
  }
  const declarations = [...new Set(outgoing.map((entry) => entry.declaration))].toSorted();
  for (const declaration of declarations) {
    const decision = await decide(scope, declaration);
    if (!decision.entitled) {
      return new Refused(declaration, decision.reason as never, decision.dependency);
    }
  }
  for (const declaration of declarations) scope.processed.add(declaration);
  return outgoing.map(({ value }) => (isLabelled(value) ? reveal(value) : value));
}

/** The labels a value takes into a store: its own, or its place's declaration if it is plain. */
export function labelsOf(declaration: string, value: unknown): string[] {
  return isLabelled(value)
    ? [...new Set([declaration, ...value.labels])].toSorted()
    : [declaration];
}
