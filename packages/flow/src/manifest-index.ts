/**
 * The manifest at runtime: the same facts the types in `manifest-types.ts` read, as lookups.
 * Built once per isolate from the manifest constant.
 */
import type { DataClass, DataOwner, PurposeId } from "@consentedge/schema";
import { FlowError } from "./errors.ts";
import { stricterClass, stricterOwner } from "./label.ts";
import type { ManifestShape } from "./manifest-types.ts";

/** What a label starts from for one data item: its purposes and the class and owner they imply. */
export interface ItemBase {
  /** Purposes the item may be used for, sorted. */
  readonly purposes: readonly PurposeId[];
  /** The strictest class among those purposes. */
  readonly class: DataClass;
  /** The strictest owner among those purposes. */
  readonly owner: DataOwner;
}

/** Lookups over one manifest. */
export interface ManifestIndex {
  /** The manifest's app slug. */
  readonly app: string;
  /** True if the manifest declares the purpose. */
  hasPurpose(purpose: string): boolean;
  /** True if the purpose declares any operation on the data item. */
  purposeHasItem(purpose: string, item: string): boolean;
  /** True if the purpose declares the recipient. */
  purposeHasRecipient(purpose: string, recipient: string): boolean;
  /** The subject key column of a store, if it has one. Throws for an undeclared store. */
  subjectKey(store: string): string | undefined;
  /** Purposes, class and owner for one item of a store. Throws if the store does not hold it. */
  storeItem(store: string, item: string): ItemBase;
  /** Everything a store holds: its items, and the purposes, class and owner over all of them. */
  storeAll(store: string): ItemBase & { readonly items: readonly string[] };
  /** Purposes, class and owner for an item collected from a request. Throws if none collects it. */
  collectedItem(item: string): ItemBase;
  /** The `to` the manifest lists for a lowering processor, if it lists it. */
  lowering(processor: string): string | undefined;
}

type Declarations = ManifestShape["purposes"];

function baseOf(purposes: readonly string[], declarations: Declarations): ItemBase {
  let dataClass: DataClass = "public";
  let owner: DataOwner = "public";
  for (const declaration of declarations) {
    if (!purposes.includes(declaration.id)) continue;
    dataClass = stricterClass(dataClass, declaration.class);
    owner = stricterOwner(owner, declaration.owner);
  }
  return { purposes: purposes.toSorted(), class: dataClass, owner };
}

/** Indexes a manifest. Does not validate it: that is `validateManifest` in the schema package. */
export function indexManifest(manifest: ManifestShape): ManifestIndex {
  const purposes = new Map(manifest.purposes.map((declaration) => [declaration.id, declaration]));
  const stores = new Map(manifest.stores.map((store) => [store.id, store]));
  const lowering = new Map(manifest.lowering.map((entry) => [entry.processor, entry.to]));
  const storeItems = new Map<string, ItemBase>();
  const wholeStores = new Map<string, ItemBase & { readonly items: readonly string[] }>();
  const collected = new Map<string, ItemBase>();

  function declared(id: string): ManifestShape["stores"][number] {
    const found = stores.get(id);
    if (!found) throw new FlowError("definition_invalid", `The manifest has no store ${id}`);
    return found;
  }

  return {
    app: manifest.app,
    hasPurpose: (purpose) => purposes.has(purpose),
    purposeHasItem: (purpose, item) => Object.hasOwn(purposes.get(purpose)?.data ?? {}, item),
    purposeHasRecipient: (purpose, recipient) =>
      purposes.get(purpose)?.recipients.includes(recipient) ?? false,
    subjectKey: (id) => declared(id).subjectKey,
    storeItem(id, item) {
      const key = `${id}\n${item}`;
      let base = storeItems.get(key);
      if (!base) {
        const named = declared(id).items[item];
        if (!named) throw new FlowError("definition_invalid", `Store ${id} has no item ${item}`);
        base = baseOf(named, manifest.purposes);
        storeItems.set(key, base);
      }
      return base;
    },
    storeAll(id) {
      let all = wholeStores.get(id);
      if (!all) {
        const { items } = declared(id);
        const named = [...new Set(Object.values(items).flat())];
        all = { ...baseOf(named, manifest.purposes), items: Object.keys(items).toSorted() };
        wholeStores.set(id, all);
      }
      return all;
    },
    collectedItem(item) {
      let base = collected.get(item);
      if (!base) {
        const collecting = manifest.purposes
          .filter((declaration) => declaration.data[item]?.includes("collect"))
          .map((declaration) => declaration.id);
        if (collecting.length === 0) {
          throw new FlowError("definition_invalid", `No purpose collects ${item}`);
        }
        base = baseOf(collecting, manifest.purposes);
        collected.set(item, base);
      }
      return base;
    },
    lowering: (processor) => lowering.get(processor),
  };
}
