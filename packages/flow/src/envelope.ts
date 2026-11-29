/**
 * The envelope: the serialised form of labelled data when it crosses a queue or rests in a store
 * (glossary: Envelope).
 */
import {
  DataClassSchema,
  DataItemSchema,
  DataOwnerSchema,
  NameSchema,
  PurposeIdSchema,
  StoreIdSchema,
  SubjectSchema,
} from "@consentedge/schema";
import * as v from "valibot";
import { FlowError } from "./errors.ts";
import { withSource, type Label } from "./label.ts";
import { reveal, seal, type AnyLabelled, type Labelled } from "./labelled.ts";

/** The envelope format's version. Readers reject versions they do not know. */
export const ENVELOPE_VERSION = 0;

/** Valibot schema for a label as it is serialised. */
export const LabelSchema = v.strictObject({
  class: DataClassSchema,
  owner: DataOwnerSchema,
  subjects: v.union([
    v.array(SubjectSchema),
    v.strictObject({
      cohort: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
      size: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
    }),
  ]),
  categories: v.array(DataItemSchema),
  purposes: v.array(PurposeIdSchema),
  sources: v.array(StoreIdSchema),
  lineage: v.array(NameSchema),
});

/** Valibot schema for an envelope. Unknown members are rejected. */
export const EnvelopeSchema = v.strictObject({
  v: v.literal(ENVELOPE_VERSION),
  label: LabelSchema,
  data: v.unknown(),
});

/** Labelled data as it leaves the isolate. `data` must be JSON-serialisable. */
export interface Envelope {
  readonly v: typeof ENVELOPE_VERSION;
  readonly label: Label;
  readonly data: unknown;
}

/** Framework-internal: the envelope of a labelled value. This is where the raw value leaves. */
export function wrap(labelled: AnyLabelled): Envelope {
  return { v: ENVELOPE_VERSION, label: labelled.label, data: reveal(labelled) };
}

/** What the receiving side declares about the data it restores. */
export interface Restore<T> {
  /** The store or queue the envelope was read from. Added to the label's sources. */
  readonly source: string;
  /** The purposes the receiving side's types claim. The label must permit every one of them. */
  readonly purposes: readonly string[];
  /** Validates the data. */
  readonly schema: v.GenericSchema<unknown, T>;
}

/**
 * Framework-internal: restores a labelled value from an envelope.
 *
 * Rejects anything that is not a valid envelope. Rejects an envelope whose label does not permit
 * all the purposes the receiving side declares, because the receiver's types would otherwise
 * claim more than the label allows. The restored label is narrowed to the declared purposes, so
 * the runtime label and the type agree.
 */
export function unwrap<T, P extends string>(
  envelope: unknown,
  restore: Restore<T>,
): Labelled<T, P> {
  const parsed = v.safeParse(EnvelopeSchema, envelope);
  if (!parsed.success) {
    throw new FlowError("envelope_invalid", `${restore.source}: not a labelled envelope`);
  }
  const { label } = parsed.output;
  const missing = restore.purposes.filter((purpose) => !label.purposes.includes(purpose));
  if (missing.length > 0) {
    throw new FlowError(
      "purpose_not_permitted",
      `${restore.source}: the envelope does not permit ${missing.join(", ")}`,
    );
  }
  const data = v.safeParse(restore.schema, parsed.output.data);
  if (!data.success) {
    throw new FlowError("envelope_invalid", `${restore.source}: the data does not validate`);
  }
  const restored = withSource({ ...label, purposes: restore.purposes.toSorted() }, restore.source);
  return seal(data.output, Object.freeze(restored));
}

/**
 * Framework-internal: the check every store and queue write makes. A store's readers are typed
 * with all the purposes the store names, so a value may be written only if it permits them all.
 * With `items`, the value must also be one of the data items the store holds.
 */
export function mustPermitAll(
  label: Label,
  purposes: readonly string[],
  sink: string,
  items?: readonly string[],
): void {
  if (items !== undefined && !items.some((item) => label.categories.includes(item))) {
    throw new FlowError("item_not_carried", `${sink}: the value is not ${items.join(" or ")}`);
  }
  const missing = purposes.filter((purpose) => !label.purposes.includes(purpose));
  if (missing.length > 0) {
    throw new FlowError(
      "purpose_not_permitted",
      `${sink}: the value may not be used for ${missing.join(", ")}`,
    );
  }
}
