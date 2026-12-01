/**
 * R2 buckets of labelled data. An object's labels rest in its custom metadata. Keys of a store
 * about subjects start with the subject's opaque ID.
 */
import type { SubjectId } from "@consentedge/schema";
import { LabelError } from "../errors.ts";
import { dropHoldingsAt, NO_REF, refOf, storeTarget } from "../holdings.ts";
import type { Instance } from "../instance.ts";
import { seal, type Labelled } from "../labelled.ts";
import type { Refused } from "../refused.ts";
import type { DeclarationId, Reach } from "../register.ts";
import { currentScope } from "../scope.ts";
import { keyOwner, requireKey, subjectPrefixes, type KeyedDefinition } from "./kv.ts";
import { bindingOf, requireIdentifier, requireRegistered, Store } from "./store.ts";
import { admit, hold, labelsOf, type Written } from "./write.ts";

/** The custom metadata entry that holds an object's labels, joined by `,`. */
export const LABELS_METADATA = "consentedge-labels";

/** An R2 bucket of labelled data. Made with {@link r2}. */
export class R2Store<D extends string> extends Store {
  readonly id: string;
  readonly binding: string;
  readonly definition: KeyedDefinition<D>;
  readonly declarations: readonly string[];

  constructor(binding: string, definition: KeyedDefinition<D>) {
    super();
    requireIdentifier(binding, "A binding name");
    this.id = `r2:${binding}/${definition.prefix}`;
    this.binding = binding;
    this.definition = definition;
    this.declarations = [definition.declaration];
  }

  #bucket(inst: Instance): R2Bucket {
    return bindingOf<R2Bucket>(inst, this);
  }

  /** Reads an object's bytes, labelled as they were written. `null` when there is none. */
  async get(key: string): Promise<Labelled<ArrayBuffer, Reach<D>> | null> {
    const { inst } = currentScope();
    requireRegistered(inst, this);
    requireKey(key);
    const object = await this.#bucket(inst).get(`${this.definition.prefix}${key}`);
    if (object === null) return null;
    const labels = (object.customMetadata?.[LABELS_METADATA] ?? "").split(",").filter(Boolean);
    const reach = inst.reach.get(this.definition.declaration);
    if (labels.length === 0 || !reach || !labels.every((entry) => reach.has(entry))) {
      throw new LabelError(
        "invalid_envelope",
        `An object in ${this.id} was not written through the SDK for ${this.definition.declaration}`,
        [this.definition.declaration],
      );
    }
    return seal(await object.arrayBuffer(), labels) as Labelled<ArrayBuffer, Reach<D>>;
  }

  /**
   * Writes an object. A labelled value fits when every one of its labels is the store's
   * declaration or one it depends on. If the current party is not entitled to the declaration,
   * nothing is written and the answer is a `Refused`.
   */
  async put(
    key: string,
    value: ArrayBuffer | string | Labelled<ArrayBuffer | string, Reach<D>> | Refused,
    options: { contentType?: string } = {},
  ): Promise<Written | Refused> {
    const scope = currentScope();
    const { inst } = scope;
    requireRegistered(inst, this);
    requireKey(key);
    const { declaration, prefix } = this.definition;
    const admitted = await admit(scope, [{ declaration, value }]);
    if (!Array.isArray(admitted)) return admitted;
    await hold(scope, this, [declaration], keyOwner(inst, this.definition, key), refOf(key));
    await this.#bucket(inst).put(`${prefix}${key}`, admitted[0] as ArrayBuffer | string, {
      customMetadata: { [LABELS_METADATA]: labelsOf(declaration, value).join(",") },
      ...(options.contentType === undefined
        ? {}
        : { httpMetadata: { contentType: options.contentType } }),
    });
    return { changes: 1 };
  }

  /** Deletes an object. */
  async delete(key: string): Promise<void> {
    const { inst } = currentScope();
    requireRegistered(inst, this);
    requireKey(key);
    await this.#bucket(inst).delete(`${this.definition.prefix}${key}`);
    await dropHoldingsAt(inst, storeTarget(this.id), { ref: refOf(key) });
  }

  /** @internal Deletes the object a holding names. */
  override async forget(inst: Instance, ref: string): Promise<void> {
    if (ref !== NO_REF) await this.#bucket(inst).delete(`${this.definition.prefix}${ref}`);
  }

  async #list(inst: Instance, prefix: string): Promise<R2Object[]> {
    const bucket = this.#bucket(inst);
    const objects: R2Object[] = [];
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
      objects.push(...page.objects);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor !== undefined);
    return objects;
  }

  async #objectsOf(inst: Instance, subject: SubjectId): Promise<R2Object[]> {
    const prefixes = subjectPrefixes(inst, this.definition, subject);
    if (!prefixes) return [];
    const exact = await this.#bucket(inst).head(prefixes.exact);
    return [...(exact ? [exact] : []), ...(await this.#list(inst, prefixes.prefix))];
  }

  /** @internal Deletes every object of the subject. */
  async erase(inst: Instance, subject: SubjectId): Promise<void> {
    const keys = (await this.#objectsOf(inst, subject)).map((object) => object.key);
    if (keys.length > 0) await this.#bucket(inst).delete(keys);
  }

  /** @internal The subject's objects: key (without the prefix), size and upload time. */
  async export(inst: Instance, subject: SubjectId): Promise<unknown> {
    return (await this.#objectsOf(inst, subject)).map((object) => ({
      key: object.key.slice(this.definition.prefix.length),
      size: object.size,
      uploaded: object.uploaded.toISOString(),
    }));
  }

  /** @internal Deletes the objects uploaded before `cutoff`. */
  async sweep(inst: Instance, _declaration: string, cutoff: number): Promise<void> {
    const old = (await this.#list(inst, this.definition.prefix))
      .filter((object) => object.uploaded.getTime() < cutoff)
      .map((object) => object.key);
    for (let i = 0; i < old.length; i += 1000) {
      await this.#bucket(inst).delete(old.slice(i, i + 1000));
    }
  }
}

/**
 * Declares an R2 bucket of labelled data.
 *
 * ```ts
 * export const uploads = r2("FILES", { declaration: "account", prefix: "avatar/", subject: "person" });
 * ```
 *
 * `binding` is the name of the R2 binding in the Worker's `env`. List the store in the `stores`
 * option.
 */
export function r2<const D extends DeclarationId>(
  binding: string,
  definition: KeyedDefinition<D>,
): R2Store<D> {
  return new R2Store(binding, definition);
}
