/**
 * The manifest: an app's declarations and section hashes at one commit (protocol §3).
 */
import * as v from "valibot";
import { DurationSchema } from "./duration.ts";
import { DataClassSchema, DataOwnerSchema, InstrumentSchema, OperationSchema } from "./enums.ts";
import { hashCanonical, HashSchema, type Hash } from "./hash.ts";
import { AppSlugSchema, PurposeIdSchema } from "./identifiers.ts";
import { LocaleSchema, RegionSchema } from "./locale.ts";
import { PROTOCOL_VERSION } from "./version.ts";

function distinct(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

/** Valibot schema for a data item name: dot-separated lowercase segments, e.g. `contact.email`. */
export const DataItemSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/, "Expected a data item such as contact.email"),
  v.maxLength(128),
);

/** Valibot schema for a store ID: `<kind>:<name>`, e.g. `d1:summaries`, `github:commits`. */
export const StoreIdSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z][a-z0-9-]*:[A-Za-z0-9._/-]+$/, "Expected a store ID such as d1:summaries"),
  v.maxLength(128),
);

/** Valibot schema for a recipient or processor name: lowercase with `.`, `_`, `-`. */
export const NameSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z0-9][a-z0-9._-]*$/, "Expected a lowercase name"),
  v.maxLength(128),
);

/**
 * Valibot schema for the `section` object of a declaration. `regions` and `locale` are the
 * optional extension of implementation note "Protocol 12.6": a policy version lists the sections
 * matching its locale and region; a section without them matches all.
 */
export const SectionRefSchema = v.strictObject({
  path: v.pipe(v.string(), v.regex(/^[^/\s][^\s]*$/, "Expected a relative path"), v.maxLength(256)),
  hash: HashSchema,
  regions: v.exactOptional(
    v.pipe(
      v.array(RegionSchema),
      v.minLength(1),
      v.check((values) => distinct(values), "Regions must be distinct"),
    ),
  ),
  locale: v.exactOptional(LocaleSchema),
});
/** The `section` object of a declaration (protocol §3). */
export type SectionRef = v.InferOutput<typeof SectionRefSchema>;

/** Valibot schema for one declaration in the manifest's `purposes` (protocol §3). */
export const PurposeSchema = v.strictObject({
  id: PurposeIdSchema,
  class: DataClassSchema,
  owner: DataOwnerSchema,
  instrument: InstrumentSchema,
  optional: v.boolean(),
  revision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  data: v.record(
    DataItemSchema,
    v.pipe(
      v.array(OperationSchema),
      v.minLength(1),
      v.check((values) => distinct(values), "Operations must be distinct"),
    ),
  ),
  recipients: v.pipe(
    v.array(NameSchema),
    v.check((values) => distinct(values), "Recipients must be distinct"),
  ),
  retention: v.exactOptional(DurationSchema),
  routes: v.exactOptional(v.array(v.pipe(v.string(), v.startsWith("/"), v.maxLength(256)))),
  cookies: v.exactOptional(
    v.array(v.pipe(v.string(), v.regex(/^[^\s;=,]+$/, "Expected a cookie name"), v.maxLength(128))),
  ),
  section: v.exactOptional(SectionRefSchema),
});
/** One declaration: the machine-readable description of a purpose (glossary: Declaration). */
export type Purpose = v.InferOutput<typeof PurposeSchema>;

/** Valibot schema for one entry of the manifest's `stores` (protocol §3). */
export const StoreSchema = v.strictObject({
  id: StoreIdSchema,
  subjectKey: v.exactOptional(v.pipe(v.string(), v.minLength(1), v.maxLength(128))),
  items: v.record(
    DataItemSchema,
    v.pipe(
      v.array(PurposeIdSchema),
      v.minLength(1, "Every data item in a store names at least one purpose"),
      v.check((values) => distinct(values), "Purposes must be distinct"),
    ),
  ),
  derivedFrom: v.exactOptional(
    v.pipe(
      v.array(StoreIdSchema),
      v.minLength(1),
      v.check((values) => distinct(values), "Sources must be distinct"),
    ),
  ),
});
/** A store declared in the manifest (glossary: Store, Derived store). */
export type Store = v.InferOutput<typeof StoreSchema>;

/** Valibot schema for one entry of the manifest's `lowering` (protocol §3). */
export const LoweringSchema = v.strictObject({
  processor: NameSchema,
  to: NameSchema,
  reason: v.pipe(v.string(), v.minLength(1), v.maxLength(500)),
});
/** A lowering processor declared in the manifest (glossary: Lowering processor). */
export type Lowering = v.InferOutput<typeof LoweringSchema>;

/** Valibot schema for a feature: an app capability that needs one or more purposes. */
export const FeatureSchema = v.strictObject({
  id: NameSchema,
  purposes: v.pipe(
    v.array(PurposeIdSchema),
    v.minLength(1),
    v.check((values) => distinct(values), "Purposes must be distinct"),
  ),
});
/** A feature (glossary: Feature). Entitled when all of its purposes are. */
export type Feature = v.InferOutput<typeof FeatureSchema>;

/**
 * Valibot schema for the manifest's shape (protocol §3). Unknown members are rejected. The rules
 * that span members are checked by `validateManifest`.
 */
export const ManifestSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  app: AppSlugSchema,
  commit: v.pipe(v.string(), v.regex(/^[0-9a-f]{7,64}$/, "Expected a commit hash")),
  purposes: v.array(PurposeSchema),
  stores: v.array(StoreSchema),
  lowering: v.array(LoweringSchema),
  features: v.exactOptional(v.array(FeatureSchema)),
});
/** A manifest (glossary: Manifest; protocol §3). */
export type Manifest = v.InferOutput<typeof ManifestSchema>;
/** A manifest before parsing: the same shape with plain strings where {@link Manifest} has hashes. */
export type ManifestInput = v.InferInput<typeof ManifestSchema>;

/** Hash of a manifest: the hash of its canonical form (protocol §1, §5 `manifest`). */
export async function hashManifest(manifest: Manifest | ManifestInput): Promise<Hash> {
  return hashCanonical(manifest);
}
