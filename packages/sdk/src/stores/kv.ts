/**
 * KV namespaces of labelled data. Values rest in an envelope with their labels. Keys of a store
 * about subjects start with the subject's opaque ID, so that the SDK can find and delete them.
 */
import { durationSeconds, type SubjectId, type SubjectKind } from "@consentedge/schema";
import type * as v from "valibot";
import { ConfigurationError } from "../errors.ts";
import { dropHoldingsAt, NO_REF, ownerOf, refOf, storeTarget } from "../holdings.ts";
import type { Instance } from "../instance.ts";
import { seal, type Labelled } from "../labelled.ts";
import type { Refused } from "../refused.ts";
import type { DeclarationId, Reach } from "../register.ts";
import { currentScope } from "../scope.ts";
import { unwrap, wrap } from "./envelope.ts";
import { bindingOf, requireIdentifier, requireRegistered, Store, subjectKey } from "./store.ts";
import { admit, hold, labelsOf, type Written } from "./write.ts";

/** The smallest expiry KV accepts, in seconds. */
const MIN_TTL_SEC = 60;

/** The definition of a key-value store (KV) or an object store (R2). */
export interface KeyedDefinition<
  D extends string,
  S extends v.GenericSchema | undefined = undefined,
> {
  /** The declaration the store's data belongs to. */
  declaration: D;
  /** What every key of the store starts with in the namespace, e.g. `profile:`. */
  prefix: string;
  /**
   * The kind of subject the data is about. Keys are then the subject's opaque ID, or the ID
   * followed by `:` and more. `null` for data about nobody (a declaration about public data).
   */
  subject: SubjectKind | null;
  /** Validates what is read (KV only). Without it a read gives `unknown`. */
  schema?: S;
}

/** The type a store with schema `S` holds. */
export type Held<S> = S extends v.GenericSchema ? v.InferOutput<S> : unknown;

/** Throws unless a key can be used in a store: not empty, no control characters. */
export function requireKey(key: string): void {
  // oxlint-disable-next-line no-control-regex -- control characters are what is refused
  if (key === "" || key.length > 400 || /[\u0000-\u001f]/.test(key)) {
    throw new ConfigurationError("A key is 1 to 400 characters without control characters");
  }
}

/** The key prefixes under which a keyed store holds a subject: the exact key and `<id>:`. */
export function subjectPrefixes(
  inst: Instance,
  definition: { prefix: string; subject: SubjectKind | null },
  subject: SubjectId,
): { exact: string; prefix: string } | undefined {
  if (definition.subject === null) return undefined;
  const key = subjectKey(inst, definition.subject, subject);
  if (key === undefined) return undefined;
  return { exact: `${definition.prefix}${key}`, prefix: `${definition.prefix}${key}:` };
}

/**
 * The owner of what a keyed store holds under a key: the subject whose opaque ID the key is, or
 * starts with before a `:`. `undefined` for a store about nobody.
 */
export function keyOwner(
  inst: Instance,
  definition: { subject: SubjectKind | null },
  key: string,
): SubjectId | undefined {
  if (definition.subject === null) return undefined;
  const end = key.indexOf(":");
  return ownerOf(inst, definition.subject, end === -1 ? key : key.slice(0, end));
}

/** A KV namespace of labelled data. Made with {@link kv}. */
export class KvStore<D extends string, S extends v.GenericSchema | undefined> extends Store {
  readonly id: string;
  readonly binding: string;
  readonly definition: KeyedDefinition<D, S>;
  readonly declarations: readonly string[];

  constructor(binding: string, definition: KeyedDefinition<D, S>) {
    super();
    requireIdentifier(binding, "A binding name");
    this.id = `kv:${binding}/${definition.prefix}`;
    this.binding = binding;
    this.definition = definition;
    this.declarations = [definition.declaration];
  }

  #namespace(inst: Instance): KVNamespace {
    return bindingOf<KVNamespace>(inst, this);
  }

  #envelopeStore(): { id: string; declaration: string; schema?: v.GenericSchema | undefined } {
    return {
      id: this.id,
      declaration: this.definition.declaration,
      schema: this.definition.schema,
    };
  }

  /** Reads a value, labelled as it was written. `null` when the key holds nothing. */
  async get(key: string): Promise<Labelled<Held<S>, Reach<D>> | null> {
    const { inst } = currentScope();
    requireRegistered(inst, this);
    requireKey(key);
    const stored = await this.#namespace(inst).get(`${this.definition.prefix}${key}`, "json");
    if (stored === null) return null;
    const { labels, body } = unwrap(inst, this.#envelopeStore(), stored);
    return seal(body, labels) as Labelled<Held<S>, Reach<D>>;
  }

  /**
   * Writes a value. A labelled value fits when every one of its labels is the store's
   * declaration or one it depends on. If the current party is not entitled to the declaration,
   * nothing is written and the answer is a `Refused`. If the declaration has a retention, the
   * value expires after it.
   */
  async put(
    key: string,
    value: Held<S> | Labelled<Held<S>, Reach<D>> | Refused,
  ): Promise<Written | Refused> {
    const scope = currentScope();
    const { inst } = scope;
    requireRegistered(inst, this);
    requireKey(key);
    const { declaration, prefix } = this.definition;
    const admitted = await admit(scope, [{ declaration, value }]);
    if (!Array.isArray(admitted)) return admitted;
    const retention = inst.declarations.get(declaration)?.retention;
    await hold(scope, this, [declaration], keyOwner(inst, this.definition, key), refOf(key));
    await this.#namespace(inst).put(
      `${prefix}${key}`,
      JSON.stringify(wrap(labelsOf(declaration, value), admitted[0])),
      retention === undefined
        ? {}
        : { expirationTtl: Math.max(MIN_TTL_SEC, durationSeconds(retention)) },
    );
    return { changes: 1 };
  }

  /** Deletes a key. */
  async delete(key: string): Promise<void> {
    const { inst } = currentScope();
    requireRegistered(inst, this);
    requireKey(key);
    await this.#namespace(inst).delete(`${this.definition.prefix}${key}`);
    await dropHoldingsAt(inst, storeTarget(this.id), { ref: refOf(key) });
  }

  /** @internal Deletes the key a holding names. */
  override async forget(inst: Instance, ref: string): Promise<void> {
    if (ref !== NO_REF) await this.#namespace(inst).delete(`${this.definition.prefix}${ref}`);
  }

  async #keysOf(inst: Instance, subject: SubjectId): Promise<string[]> {
    const prefixes = subjectPrefixes(inst, this.definition, subject);
    if (!prefixes) return [];
    const namespace = this.#namespace(inst);
    const keys: string[] = [];
    if ((await namespace.get(prefixes.exact)) !== null) keys.push(prefixes.exact);
    let cursor: string | undefined;
    do {
      const page = await namespace.list({ prefix: prefixes.prefix, ...(cursor ? { cursor } : {}) });
      for (const entry of page.keys) keys.push(entry.name);
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor !== undefined);
    return keys;
  }

  /** @internal Deletes every key of the subject. The store has one declaration, so all goes. */
  async erase(inst: Instance, subject: SubjectId): Promise<void> {
    const namespace = this.#namespace(inst);
    for (const key of await this.#keysOf(inst, subject)) await namespace.delete(key);
  }

  /** @internal The subject's values by key, without the store's prefix. */
  async export(inst: Instance, subject: SubjectId): Promise<unknown> {
    const namespace = this.#namespace(inst);
    const values: Record<string, unknown> = {};
    for (const key of await this.#keysOf(inst, subject)) {
      const stored = await namespace.get(key, "json");
      if (stored === null) continue;
      values[key.slice(this.definition.prefix.length)] = unwrap(
        inst,
        { id: this.id, declaration: this.definition.declaration },
        stored,
      ).body;
    }
    return values;
  }

  /** @internal Nothing to do: values are written with the retention as their expiry. */
  async sweep(): Promise<void> {}
}

/**
 * Declares a KV namespace of labelled data.
 *
 * ```ts
 * export const drafts = kv("CACHE", { declaration: "newsletter", prefix: "draft:", subject: "person" });
 * ```
 *
 * `binding` is the name of the KV binding in the Worker's `env`. List the store in the `stores`
 * option.
 */
export function kv<
  const D extends DeclarationId,
  S extends v.GenericSchema | undefined = undefined,
>(binding: string, definition: KeyedDefinition<D, S>): KvStore<D, S> {
  return new KvStore(binding, definition);
}
