/**
 * KV and queues as sources: the label is read from the entry's metadata or from the message's
 * envelope. Data without one is rejected, or labelled by the store's declared default.
 */
import * as v from "valibot";
import { EnvelopeSchema, unwrap, type ENVELOPE_VERSION } from "../envelope.ts";
import { FlowError } from "../errors.ts";
import { seal, type AnyLabelled } from "../labelled.ts";
import { binding, type Runtime } from "../runtime.ts";
import type { EnvelopeStore } from "../stores.ts";

/** What a KV entry's metadata holds. The entry's value is the data, as JSON. */
export interface KvMetadata {
  readonly v: typeof ENVELOPE_VERSION;
  readonly label: unknown;
}

function restore(
  runtime: Runtime,
  store: EnvelopeStore<"kv" | "queue", string, unknown>,
  envelope: unknown,
  bare: unknown,
): AnyLabelled {
  const all = runtime.index.storeAll(store.id);
  if (store.unlabelled !== undefined && !v.is(EnvelopeSchema, envelope)) {
    // The declared default: bare data is labelled with what the manifest says about the store.
    const data = v.safeParse(store.schema, bare);
    if (!data.success) {
      throw new FlowError("envelope_invalid", `${store.id}: the data does not validate`);
    }
    return seal(
      data.output,
      Object.freeze({
        class: all.class,
        owner: all.owner,
        subjects: store.unlabelled(data.output).toSorted(),
        categories: all.items,
        purposes: all.purposes,
        sources: [store.id],
        lineage: [],
      }),
    );
  }
  return unwrap(envelope, { source: store.id, purposes: all.purposes, schema: store.schema });
}

/** Framework-internal: restores the labelled value of a KV entry; `undefined` if there is none. */
export async function kvGet(
  runtime: Runtime,
  store: EnvelopeStore<"kv", string, unknown>,
  key: string,
): Promise<AnyLabelled | undefined> {
  const entry = await binding<KVNamespace>(runtime, store.binding).getWithMetadata<
    unknown,
    KvMetadata
  >(key, "json");
  if (entry.value === null) return undefined;
  const envelope = { v: entry.metadata?.v, label: entry.metadata?.label, data: entry.value };
  return restore(runtime, store, envelope, entry.value);
}

/** Framework-internal: restores the labelled value of a queue message body. */
export function queueReceive(
  runtime: Runtime,
  store: EnvelopeStore<"queue", string, unknown>,
  body: unknown,
): AnyLabelled {
  return restore(runtime, store, body, body);
}
