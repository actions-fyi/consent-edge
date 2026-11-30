/**
 * The envelope in which a labelled value rests in KV or travels through a queue: the value and
 * its labels together, so that a read gives back exactly what was written.
 */
import * as v from "valibot";
import { LabelError } from "../errors.ts";
import { validate } from "../input.ts";
import type { Instance } from "../instance.ts";

/** Marks an envelope and gives its version. */
export const ENVELOPE_VERSION = 0;

const EnvelopeSchema = v.object({
  consentedge: v.literal(ENVELOPE_VERSION),
  labels: v.array(v.string()),
  body: v.unknown(),
});

/** A value with its labels, as stored. */
export interface Envelope {
  consentedge: typeof ENVELOPE_VERSION;
  labels: string[];
  body: unknown;
}

/** Wraps a value for a store. */
export function wrap(labels: readonly string[], body: unknown): Envelope {
  return { consentedge: ENVELOPE_VERSION, labels: [...labels], body };
}

/**
 * Reads an envelope from a store of `declaration`. Throws a `LabelError` if it is not one, or if
 * it carries a label outside the reach of the store's declaration: such a value was not written
 * through the SDK. With a schema the body is validated.
 */
export function unwrap(
  inst: Instance,
  store: { id: string; declaration: string; schema?: v.GenericSchema | undefined },
  stored: unknown,
): { labels: string[]; body: unknown } {
  const parsed = v.safeParse(EnvelopeSchema, stored);
  const reach = inst.reach.get(store.declaration);
  if (!parsed.success || !reach || !parsed.output.labels.every((label) => reach.has(label))) {
    throw new LabelError(
      "invalid_envelope",
      `A value in ${store.id} was not written through the SDK for ${store.declaration}`,
      [store.declaration],
    );
  }
  const { labels, body } = parsed.output;
  return { labels, body: store.schema ? validate(store.schema, body) : body };
}
