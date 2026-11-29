/**
 * What the declarations promise and the app has registered no callback for. The SDK does not know
 * the app's tables: erasing a store, deleting after a withdrawal and enforcing a retention are
 * done by callbacks, and a missing one means nothing happens. Pure.
 */
import type { Manifest, PurposeId } from "@consentedge/schema";
import type { ConsentedgeOptions } from "./config.ts";
import { purposeStoreItems } from "./declared.ts";

/**
 * The stores an erasure has to reach that have no `erase` callback. An erasure of everything
 * reaches every declared store that is keyed by a subject (`subjectKey`), derived stores included
 * (legal rule R4: a derived store that is still linkable is erased with its sources). An erasure
 * for one purpose reaches the stores that keep items for that purpose alone.
 */
export function storesWithoutErase(
  manifest: Manifest,
  stores: ConsentedgeOptions["stores"],
  purpose?: PurposeId | null,
): string[] {
  return manifest.stores
    .filter((store) => {
      if (stores?.[store.id]?.erase) return false;
      if (purpose === undefined || purpose === null) return store.subjectKey !== undefined;
      return Object.values(store.items).some(
        (purposes) => purposes.length === 1 && purposes[0] === purpose,
      );
    })
    .map((store) => store.id);
}

/**
 * The purposes that can end for a subject (consent, or an instrument one can object to), keep
 * data for themselves alone, and have no deletion callback (legal rule C6).
 */
export function purposesWithoutDeletion(
  manifest: Manifest,
  deletion: ConsentedgeOptions["deletion"],
): PurposeId[] {
  return manifest.purposes
    .filter(
      (purpose) =>
        ["consent", "legitimate_interest", "source_terms"].includes(purpose.instrument) &&
        !deletion?.[purpose.id] &&
        purposeStoreItems(manifest, purpose.id).exclusive.length > 0,
    )
    .map((purpose) => purpose.id);
}

/**
 * The purposes that keep data in a store and have no retention callback, or declare no retention
 * at all (legal rule R3): nothing limits how long their data is kept.
 */
export function purposesWithoutRetention(
  manifest: Manifest,
  retention: ConsentedgeOptions["retention"],
): PurposeId[] {
  return manifest.purposes
    .filter((purpose) => {
      const items = purposeStoreItems(manifest, purpose.id);
      if (items.exclusive.length + items.shared.length === 0) return false;
      return purpose.retention === undefined || !retention?.[purpose.id];
    })
    .map((purpose) => purpose.id);
}
