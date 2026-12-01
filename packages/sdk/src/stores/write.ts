/**
 * What every write to a store goes through: refusals pass along, labels must be within the
 * reach of the store's declaration, and the current party must be entitled to it.
 */
import type { SubjectId } from "@consentedge/schema";
import { decide } from "../decide.ts";
import { requireWithinReach } from "../declaration.ts";
import { keepHoldings, scopeOwner, storeTarget } from "../holdings.ts";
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

/**
 * Keeps the holdings of a write that was admitted (protocol §7): one per declaration written to,
 * for the owner the place names, or else for the party of the scope. Without an owner nothing is
 * kept: the data is about nobody. It is kept before the data is written, so that a failure in
 * between leaves a holding without data, never data without a holding.
 */
export async function hold(
  scope: Scope,
  store: { id: string },
  declarations: readonly string[],
  owner: SubjectId | undefined,
  ref: string,
): Promise<void> {
  const subject = owner ?? scopeOwner(scope);
  if (subject === undefined) return;
  const target = storeTarget(store.id);
  await keepHoldings(
    scope.inst,
    [...new Set(declarations)].map((declaration) => ({ subject, declaration, target, ref })),
  );
}

/** The labels a value takes into a store: its own, or its place's declaration if it is plain. */
export function labelsOf(declaration: string, value: unknown): string[] {
  return isLabelled(value)
    ? [...new Set([declaration, ...value.labels])].toSorted()
    : [declaration];
}
