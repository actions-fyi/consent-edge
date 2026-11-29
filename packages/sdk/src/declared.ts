/**
 * Lookups in a manifest's declarations: stores per purpose, purposes per route. Pure.
 */
import type { Manifest, Purpose, PurposeId, Store } from "@consentedge/schema";
import type { StoreItems } from "./config.ts";

function storeItems(store: Store, items: string[]): StoreItems {
  return {
    store: store.id,
    ...(store.subjectKey === undefined ? {} : { subjectKey: store.subjectKey }),
    items,
  };
}

/**
 * The store items a manifest declares for a purpose: `exclusive` items name that purpose alone,
 * `shared` items name it and at least one other. Stores without such items are left out.
 */
export function purposeStoreItems(
  manifest: Manifest | null,
  purpose: PurposeId,
): { exclusive: StoreItems[]; shared: StoreItems[] } {
  const exclusive: StoreItems[] = [];
  const shared: StoreItems[] = [];
  for (const store of manifest?.stores ?? []) {
    const only: string[] = [];
    const also: string[] = [];
    for (const [item, purposes] of Object.entries(store.items)) {
      if (!purposes.includes(purpose)) continue;
      (purposes.length === 1 ? only : also).push(item);
    }
    if (only.length > 0) exclusive.push(storeItems(store, only));
    if (also.length > 0) shared.push(storeItems(store, also));
  }
  return { exclusive, shared };
}

/**
 * True when a declared route pattern covers a request path. A pattern is a path in which `*`
 * stands for any run of characters; a pattern ending in `/*` also covers the path before it, so
 * `/api/summaries/*` covers `/api/summaries` and `/api/summaries/42/items`.
 */
export function routeMatches(pattern: string, path: string): boolean {
  if (pattern.endsWith("/*") && path === pattern.slice(0, -2)) return true;
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(path);
}

/** The purposes of a manifest that declare a route covering the path. */
export function purposesForRoute(manifest: Manifest | null, path: string): Purpose[] {
  return (manifest?.purposes ?? []).filter((purpose) =>
    (purpose.routes ?? []).some((pattern) => routeMatches(pattern, path)),
  );
}
