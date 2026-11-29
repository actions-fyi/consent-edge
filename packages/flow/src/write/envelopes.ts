/**
 * KV and queues as sinks: the label is written to the entry's metadata or to the message's
 * envelope.
 */
import { mustPermitAll, wrap } from "../envelope.ts";
import { FlowError } from "../errors.ts";
import type { AnyLabelled } from "../labelled.ts";
import type { KvMetadata } from "../read/envelopes.ts";
import { binding, type Runtime } from "../runtime.ts";
import type { EnvelopeStore } from "../stores.ts";

/** The most metadata a KV entry can carry, in bytes of JSON. */
export const KV_METADATA_LIMIT = 1024;

/** Framework-internal: writes a labelled value to KV, its label in the entry's metadata. */
export async function kvPut(
  runtime: Runtime,
  store: EnvelopeStore<"kv", string, unknown>,
  key: string,
  value: AnyLabelled,
): Promise<void> {
  const all = runtime.index.storeAll(store.id);
  mustPermitAll(value.label, all.purposes, store.id, all.items);
  const envelope = wrap(value);
  const metadata: KvMetadata = { v: envelope.v, label: envelope.label };
  const size = new TextEncoder().encode(JSON.stringify(metadata)).byteLength;
  if (size > KV_METADATA_LIMIT) {
    throw new FlowError(
      "label_too_large",
      `${store.id}: the label needs ${size} bytes of metadata; KV allows ${KV_METADATA_LIMIT}`,
    );
  }
  await binding<KVNamespace>(runtime, store.binding).put(key, JSON.stringify(envelope.data), {
    metadata,
  });
}

/** Framework-internal: sends a labelled value to a queue as an envelope. */
export async function queueSend(
  runtime: Runtime,
  store: EnvelopeStore<"queue", string, unknown>,
  value: AnyLabelled,
): Promise<void> {
  const all = runtime.index.storeAll(store.id);
  mustPermitAll(value.label, all.purposes, store.id, all.items);
  await binding<Queue>(runtime, store.binding).send(wrap(value), { contentType: "json" });
}
