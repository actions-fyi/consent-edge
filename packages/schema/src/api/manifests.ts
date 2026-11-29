/**
 * Bodies of the manifest and policy version endpoints (protocol §10, "Manifests").
 */
import * as v from "valibot";
import { PolicyVersionStateSchema, TierSchema } from "../enums.ts";
import { HashSchema } from "../hash.ts";
import { ManifestSchema, NameSchema } from "../manifest.ts";
import { PolicyVersionSchema } from "../policy-version.ts";
import { TimestampSchema } from "../time.ts";

/** Valibot schema for a section's text with its hash (`hashSection` of the text). */
export const SectionTextSchema = v.strictObject({
  hash: HashSchema,
  text: v.pipe(v.string(), v.maxLength(200_000)),
});
/** A section's text with its hash. */
export type SectionText = v.InferOutput<typeof SectionTextSchema>;

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/manifests`: the manifest, the text of
 * every section it references (template variables already resolved), the tier the author
 * declared, and optionally when the resulting policy versions take effect.
 */
export const ManifestSubmitRequestSchema = v.strictObject({
  manifest: ManifestSchema,
  sections: v.array(SectionTextSchema),
  tier: TierSchema,
  effectiveAt: v.exactOptional(TimestampSchema),
});
/** Request body of `POST /v1/apps/{app}/manifests`. */
export type ManifestSubmitRequest = v.InferOutput<typeof ManifestSubmitRequestSchema>;

/**
 * Valibot schema for a policy version as core reports it: its ID, the hashed object, its
 * lifecycle state, and the document revision it carries (see the README).
 */
export const PolicyVersionRecordSchema = v.object({
  id: HashSchema,
  version: PolicyVersionSchema,
  state: PolicyVersionStateSchema,
  revision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
});
/** A policy version with its ID and state. */
export type PolicyVersionRecord = v.InferOutput<typeof PolicyVersionRecordSchema>;

/** Valibot schema for the response of `POST /v1/apps/{app}/manifests`. */
export const ManifestSubmitResponseSchema = v.object({
  /** Hash of the submitted manifest. */
  manifest: HashSchema,
  tier: v.object({ declared: TierSchema, minimum: TierSchema }),
  /** The pending policy versions the submission created. */
  policyVersions: v.array(PolicyVersionRecordSchema),
  /** Lowering processors flagged for review. */
  review: v.object({ loweringProcessors: v.array(NameSchema) }),
});
/** Response body of `POST /v1/apps/{app}/manifests`. */
export type ManifestSubmitResponse = v.InferOutput<typeof ManifestSubmitResponseSchema>;

/** Valibot schema for the response of `GET /v1/apps/{app}/manifests/current`. */
export const ManifestCurrentResponseSchema = v.object({
  manifest: ManifestSchema,
  hash: HashSchema,
  publishedAt: TimestampSchema,
});
/** Response body of `GET /v1/apps/{app}/manifests/current`. */
export type ManifestCurrentResponse = v.InferOutput<typeof ManifestCurrentResponseSchema>;

/**
 * Valibot schema for the request of `POST /v1/policy-versions/{id}/approve`. The approver is the
 * authenticated privacy contact; the body is empty.
 */
export const PolicyVersionApproveRequestSchema = v.strictObject({});
/** Request body of `POST /v1/policy-versions/{id}/approve`. */
export type PolicyVersionApproveRequest = v.InferOutput<typeof PolicyVersionApproveRequestSchema>;

/** Valibot schema for the response of `POST /v1/policy-versions/{id}/approve`. */
export const PolicyVersionApproveResponseSchema = v.object({
  ...PolicyVersionRecordSchema.entries,
  approvedAt: TimestampSchema,
});
/** Response body of `POST /v1/policy-versions/{id}/approve`. */
export type PolicyVersionApproveResponse = v.InferOutput<typeof PolicyVersionApproveResponseSchema>;
