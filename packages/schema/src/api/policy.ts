/**
 * Bodies of the policy endpoints (protocol §6, §11).
 */
import * as v from "valibot";
import { MAX_PRIVACY_MD_LENGTH } from "../privacy-md.ts";
import { PolicyVersionNumberSchema, PolicyVersionSchema } from "../policy-version.ts";
import { VariableValuesSchema } from "../template.ts";
import { TimestampSchema } from "../time.ts";

const content = v.pipe(v.string(), v.maxLength(MAX_PRIVACY_MD_LENGTH));

/** Valibot schema for an error in a reported or authored `PRIVACY.md`. */
export const PolicyIssueSchema = v.object({
  code: v.string(),
  line: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  message: v.string(),
});

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/policy/observed`: the `PRIVACY.md` the
 * middleware read from the app, as served, and when.
 */
export const PolicyObservedRequestSchema = v.strictObject({
  content,
  observedAt: TimestampSchema,
});
/** Request body of `POST /v1/apps/{app}/policy/observed`. */
export type PolicyObservedRequest = v.InferOutput<typeof PolicyObservedRequestSchema>;

/**
 * Valibot schema for the response of `POST /v1/apps/{app}/policy/observed` and
 * `POST /v1/apps/{app}/policy/authored`:
 *
 * - `known`: the content is the app's latest version; nothing was created.
 * - `created`: the content is new and was given the next version number.
 * - `invalid`: the content is not a valid `PRIVACY.md`; nothing was created.
 */
export const PolicyObservedResponseSchema = v.variant("status", [
  v.object({ status: v.literal("known"), version: PolicyVersionSchema }),
  v.object({ status: v.literal("created"), version: PolicyVersionSchema }),
  v.object({ status: v.literal("invalid"), issues: v.array(PolicyIssueSchema) }),
]);
/** Response body of the two endpoints that take policy content. */
export type PolicyObservedResponse = v.InferOutput<typeof PolicyObservedResponseSchema>;

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/policy/authored`: the policy an
 * administrator wrote for a site without the SDK, in the `PRIVACY.md` format.
 */
export const PolicyAuthoredRequestSchema = v.strictObject({ content });
/** Request body of `POST /v1/apps/{app}/policy/authored`. */
export type PolicyAuthoredRequest = v.InferOutput<typeof PolicyAuthoredRequestSchema>;

/**
 * Valibot schema for a policy version with its text: the `PRIVACY.md` content as it was
 * observed or authored. `GET /v1/apps/{app}/policy/versions/{number}` answers it.
 */
export const PolicyVersionRecordSchema = v.object({ version: PolicyVersionSchema, content });
/** A policy version with its text. */
export type PolicyVersionRecord = v.InferOutput<typeof PolicyVersionRecordSchema>;

/**
 * Valibot schema for the response of `GET /v1/apps/{app}/policy`: the version in force with its
 * text and the variable values it was approved with (`version.variables`), and the number of the
 * latest version that awaits approval, if any. Status 404 when no version is in force.
 */
export const PolicyInForceResponseSchema = v.object({
  version: PolicyVersionSchema,
  content,
  pending: v.nullable(PolicyVersionNumberSchema),
});
/** Response body of `GET /v1/apps/{app}/policy`. */
export type PolicyInForceResponse = v.InferOutput<typeof PolicyInForceResponseSchema>;

/** Valibot schema for the response of `GET /v1/apps/{app}/policy/versions`: newest first. */
export const PolicyVersionsResponseSchema = v.object({ versions: v.array(PolicyVersionSchema) });
/** Response body of `GET /v1/apps/{app}/policy/versions`. */
export type PolicyVersionsResponse = v.InferOutput<typeof PolicyVersionsResponseSchema>;

/**
 * Valibot schema for the request of `POST …/versions/{number}/approve`: a value for every
 * variable the policy uses, and from when the version is in force (now if absent).
 */
export const PolicyApproveRequestSchema = v.strictObject({
  variables: VariableValuesSchema,
  effectiveAt: v.exactOptional(TimestampSchema),
});
/** Request body of `POST …/versions/{number}/approve`. */
export type PolicyApproveRequest = v.InferOutput<typeof PolicyApproveRequestSchema>;

/** Valibot schema for the response of the approve and reject endpoints: the version as it is now. */
export const PolicyDecisionResponseSchema = v.object({ version: PolicyVersionSchema });
/** Response body of the approve and reject endpoints. */
export type PolicyDecisionResponse = v.InferOutput<typeof PolicyDecisionResponseSchema>;
