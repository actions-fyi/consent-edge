/**
 * Query and bodies of the entitlement endpoints (protocol §8).
 */
import * as v from "valibot";
import { InstrumentSchema } from "../enums.ts";
import { ENTITLEMENT_REASONS } from "../entitlements.ts";
import { HashSchema } from "../hash.ts";
import { OrganisationSubjectSchema, PurposeIdSchema, SubjectSchema } from "../identifiers.ts";
import { DocumentSchema } from "../policy-version.ts";
import { TimestampSchema } from "../time.ts";

const revision = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

/**
 * Valibot schema for the query of `GET /v1/entitlements` and `GET /v1/entitlements/token`:
 * `subject`, and `org` when the subject is a person acting within an organisation.
 */
export const EntitlementsQuerySchema = v.object({
  subject: SubjectSchema,
  org: v.exactOptional(OrganisationSubjectSchema),
});
/** Query of the entitlement endpoints. */
export type EntitlementsQuery = v.InferOutput<typeof EntitlementsQuerySchema>;

/** Valibot schema for the decision on one purpose. */
export const PurposeDecisionSchema = v.object({
  purpose: PurposeIdSchema,
  instrument: InstrumentSchema,
  revision,
  entitled: v.boolean(),
  reason: v.picklist(ENTITLEMENT_REASONS),
  party: v.exactOptional(v.picklist(["subject", "organisation"])),
});
/** The decision on one purpose, as `entitled()` made it. */
export type PurposeDecision = v.InferOutput<typeof PurposeDecisionSchema>;

/** Valibot schema for a pending prompt. */
export const PromptSchema = v.variant("kind", [
  v.object({
    /** Ask for consent to an optional purpose. */
    kind: v.literal("consent"),
    purpose: PurposeIdSchema,
    revision,
    section: v.exactOptional(HashSchema),
    policy: v.exactOptional(HashSchema),
  }),
  v.object({
    /** Ask to accept a document (terms, processing agreement, confidentiality terms). */
    kind: v.literal("acceptance"),
    document: DocumentSchema,
    revision,
    policy: HashSchema,
  }),
  v.object({
    /** Show a notice about a changed document. No answer is needed. */
    kind: v.literal("notice"),
    document: DocumentSchema,
    policy: HashSchema,
  }),
]);
/** A pending prompt: what the subject has yet to be asked or shown. */
export type Prompt = v.InferOutput<typeof PromptSchema>;

/** Valibot schema for the response of `GET /v1/entitlements`. */
export const EntitlementsResponseSchema = v.object({
  subject: SubjectSchema,
  org: v.exactOptional(OrganisationSubjectSchema),
  /** Hash of the published manifest the decisions were made against; `null` if none is published. */
  manifest: v.nullable(HashSchema),
  decisions: v.array(PurposeDecisionSchema),
  prompts: v.array(PromptSchema),
  evaluatedAt: TimestampSchema,
});
/** Response body of `GET /v1/entitlements`. */
export type EntitlementsResponse = v.InferOutput<typeof EntitlementsResponseSchema>;

/** Valibot schema for the response of `GET /v1/entitlements/token`. */
export const EntitlementTokenResponseSchema = v.object({
  /** A JWT with `EntitlementTokenClaims`, signed by core. */
  token: v.string(),
  expiresAt: TimestampSchema,
});
/** Response body of `GET /v1/entitlements/token`. */
export type EntitlementTokenResponse = v.InferOutput<typeof EntitlementTokenResponseSchema>;
