/**
 * Collection checks (roadmap M2: "undeclared input fields are dropped"): a filter for request
 * bodies that keeps only the fields a route is declared to collect.
 */
import type { SubjectId } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { purposesForRoute } from "./declared.ts";
import { evaluate, loadCheckParties, type CheckOptions } from "./entitlements.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** Options of {@link filterInput}. */
export interface FilterOptions extends CheckOptions {
  /**
   * Which data item each body field carries, e.g. `{ email: "contact.email" }`. A field that is
   * not listed is taken to carry the data item of its own name.
   */
  fields?: Readonly<Record<string, string>>;
  /**
   * The subject the input is about. With it, a field is kept only if a purpose that collects its
   * data item on this route is entitled for the subject. Without it, the declaration alone
   * decides.
   */
  subject?: SubjectId;
}

/** Result of {@link filterInput}. */
export interface FilteredInput<T> {
  /** The body with only the declared fields. */
  value: Partial<T>;
  /** Names of the fields that were dropped. Field names only, never values. */
  dropped: string[];
}

/**
 * Drops the fields of a request body that the route is not declared to collect.
 *
 * The declared inputs of a route are the data items with the operation `collect` in the purposes
 * of the published manifest whose `routes` cover the path. Only the top level of the body is
 * looked at; a kept field is kept whole.
 */
export async function filterInput<T extends Record<string, unknown>>(
  ctx: Context,
  route: string,
  body: T,
  options: FilterOptions = {},
): Promise<FilteredInput<T>> {
  const snapshot = await loadSnapshot(ctx);
  const parties =
    options.subject === undefined
      ? undefined
      : await loadCheckParties(ctx, options.subject, options);
  const collected = new Set<string>();
  for (const purpose of purposesForRoute(snapshot.manifest, route)) {
    if (parties && !evaluate(ctx, snapshot, parties, purpose.id).entitled) continue;
    for (const [item, operations] of Object.entries(purpose.data)) {
      if (operations.includes("collect")) collected.add(item);
    }
  }
  const value: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [field, content] of Object.entries(body)) {
    const item = options.fields?.[field] ?? field;
    if (collected.has(item)) value[field] = content;
    else dropped.push(field);
  }
  return { value: value as Partial<T>, dropped };
}
