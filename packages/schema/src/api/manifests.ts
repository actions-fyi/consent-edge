/**
 * Bodies of the manifest and policy version endpoints (protocol §10, "Manifests").
 */
import * as v from "valibot";
import { PolicyVersionStateSchema, TierSchema } from "../enums.ts";
import { HashSchema } from "../hash.ts";
import { PurposeIdSchema } from "../identifiers.ts";
import { ManifestSchema, NameSchema } from "../manifest.ts";
import { LocaleSchema, RegionSchema } from "../locale.ts";
import { DocumentSchema, PolicyVersionSchema } from "../policy-version.ts";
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
 * lifecycle state, and the document revision it carries (protocol §5).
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

/**
 * Valibot schema for what the deployment decides about an app's purposes and state, which both
 * sides must agree on to compute the same entitlements (protocol §6, §8).
 */
export const DeploymentStateSchema = v.object({
  /** The purposes of the published manifest the deployment has enabled (protocol §8). */
  enabledPurposes: v.array(PurposeIdSchema),
  /** The deployment's skew window for grant state (protocol §6), in seconds. */
  skewWindowSeconds: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
/** The deployment's settings an app evaluates with. */
export type DeploymentState = v.InferOutput<typeof DeploymentStateSchema>;

/** Valibot schema for the response of `GET /v1/apps/{app}/manifests/current`. */
export const ManifestCurrentResponseSchema = v.object({
  manifest: ManifestSchema,
  hash: HashSchema,
  publishedAt: TimestampSchema,
  /** What the deployment has switched on, and its skew window. */
  deployment: DeploymentStateSchema,
  /**
   * The highest revision ever published for each purpose of the app, including purposes the
   * published manifest no longer declares. A check passes it to `computeMinimumTier` as
   * `history`.
   */
  revisions: v.record(PurposeIdSchema, v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
});
/** Response body of `GET /v1/apps/{app}/manifests/current`. */
export type ManifestCurrentResponse = v.InferOutput<typeof ManifestCurrentResponseSchema>;

/**
 * Valibot schema for the response of `GET /v1/apps/{app}/manifests/base`: what core compares the
 * app's next submission with. `manifest` and `hash` are `null` while the app has neither a
 * published manifest nor an approved one.
 */
export const ManifestBaseResponseSchema = v.object({
  manifest: v.nullable(ManifestSchema),
  hash: v.nullable(HashSchema),
  /**
   * `true` when the base is the published manifest; `false` when it is approved and comes into
   * force later.
   */
  inForce: v.boolean(),
  /** As in {@link ManifestCurrentResponseSchema}: `history` for `computeMinimumTier`. */
  revisions: v.record(PurposeIdSchema, v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
});
/** Response body of `GET /v1/apps/{app}/manifests/base`. */
export type ManifestBaseResponse = v.InferOutput<typeof ManifestBaseResponseSchema>;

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

/**
 * Valibot schema for a policy version in force, with the members the `policy.published` webhook
 * announces it with: an app that reads this list learns what the webhooks would have told it.
 */
export const PublishedPolicyVersionSchema = v.object({
  policy: HashSchema,
  document: DocumentSchema,
  locale: LocaleSchema,
  region: RegionSchema,
  /** The document revision the version carries. */
  revision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  manifest: HashSchema,
  effectiveAt: TimestampSchema,
  /** Tier of the change that created the version (protocol §4). */
  tier: TierSchema,
  /**
   * Subjects who have seen no version of the document that took effect at or after this moment
   * are due a notice: the effective date of the document's last version that was not an
   * editorial change, or of its first version.
   */
  noticeFrom: TimestampSchema,
});
/** A policy version in force, as `GET /v1/apps/{app}/policy-versions` lists it. */
export type PublishedPolicyVersion = v.InferOutput<typeof PublishedPolicyVersionSchema>;

/**
 * Valibot schema for the response of `GET /v1/apps/{app}/policy-versions`: for every document,
 * locale and region the version that came into force last. Empty while nothing is published.
 */
export const PublishedPolicyVersionsResponseSchema = v.object({
  policyVersions: v.array(PublishedPolicyVersionSchema),
});
/** Response body of `GET /v1/apps/{app}/policy-versions`. */
export type PublishedPolicyVersionsResponse = v.InferOutput<
  typeof PublishedPolicyVersionsResponseSchema
>;
