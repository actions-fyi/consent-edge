/**
 * What every store has in common: an ID, the declarations its data belongs to, and how the
 * SDK erases, exports and expires what it holds.
 */
import { parseSubject, type SubjectId, type SubjectKind } from "@consentedge/schema";
import { ConfigurationError, LabelError } from "../errors.ts";
import { isTarget, storeTarget } from "../holdings.ts";
import type { Instance } from "../instance.ts";
import type { BuildDeclaration } from "../register.ts";

/** A store of labelled data: a D1 table, a KV namespace, an R2 bucket or a queue. */
export abstract class Store {
  /** `d1:DB.users`, `kv:CACHE/profile:`, `r2:FILES/uploads/`, `queue:JOBS`. */
  abstract readonly id: string;
  /** The name of the binding in the Worker's `env`. */
  abstract readonly binding: string;
  /** Every declaration the store names, sorted. */
  abstract readonly declarations: readonly string[];

  /**
   * @internal Erases what the store holds about a subject: everything, or with `declaration`
   * only the data labelled with it.
   */
  abstract erase(inst: Instance, subject: SubjectId, declaration?: string): Promise<void>;
  /** @internal Everything the store holds about a subject, as JSON-serialisable data. */
  abstract export(inst: Instance, subject: SubjectId): Promise<unknown>;
  /** @internal Removes the data of a declaration that is older than `cutoff` (epoch ms). */
  abstract sweep(inst: Instance, declaration: string, cutoff: number): Promise<void>;
  /**
   * @internal Deletes what one holding names by its reference, where the store can: a key of a
   * KV namespace or a bucket. A table is erased by its subject column, and a queue holds nothing.
   */
  async forget(_inst: Instance, _ref: string): Promise<void> {}
  /** @internal Checks the store's own definition against the build. Throws `ConfigurationError`. */
  check(_declarations: ReadonlyMap<string, BuildDeclaration>): void {}
}

/** Checks the stores of an instance: unique IDs, known declarations, sound definitions. */
export function checkStores(
  stores: readonly Store[],
  declarations: ReadonlyMap<string, BuildDeclaration>,
): void {
  const ids = new Set<string>();
  for (const store of stores) {
    if (!(store instanceof Store)) throw new ConfigurationError("stores must list SDK stores");
    if (ids.has(store.id)) throw new ConfigurationError(`Store ${store.id} is listed twice`);
    ids.add(store.id);
    // The ID names the store in holdings and in deletion rules (protocol §7).
    if (!isTarget(storeTarget(store.id))) {
      throw new ConfigurationError(
        `Store ${store.binding}: its name must be at most 256 printable ASCII characters without spaces`,
      );
    }
    for (const id of store.declarations) {
      if (!declarations.has(id)) {
        throw new ConfigurationError(`Store ${store.id} names a declaration the build lacks`);
      }
    }
    store.check(declarations);
  }
}

/** Throws unless the store is one the instance knows: deletion and retention go by that list. */
export function requireRegistered(inst: Instance, store: Store): void {
  if (!inst.stores.includes(store)) {
    throw new LabelError(
      "unregistered_store",
      `Store ${store.id} is not listed in the stores option`,
    );
  }
}

/** The binding a store names, from the Worker's `env`. */
export function bindingOf<T>(inst: Instance, store: Store): T {
  const value = inst.env[store.binding];
  if (value === undefined || value === null) {
    throw new ConfigurationError(`No binding named ${store.binding}`);
  }
  return value as T;
}

/**
 * The key under which a store of subjects of `kind` holds a subject: the opaque ID. `undefined`
 * when the subject is of another kind or of another app: the store holds nothing about it.
 */
export function subjectKey(
  inst: Instance,
  kind: SubjectKind,
  subject: SubjectId,
): string | undefined {
  const parsed = parseSubject(subject);
  if (!parsed || parsed.kind !== kind) return undefined;
  if (parsed.kind !== "device" && parsed.app !== inst.app) return undefined;
  return parsed.id;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Throws unless `name` can stand in SQL or name a binding as it is. */
export function requireIdentifier(name: string, what: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new ConfigurationError(`${what} must be letters, digits and underscores`);
  }
}
