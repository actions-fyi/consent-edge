/**
 * Bodies of the consent endpoints: recording a consent with its proof, reading a party's state,
 * and identity merge (protocol §7, §11).
 */
import * as v from "valibot";
import { ConsentStateSchema } from "../consent.ts";
import { EventSchema, StoredEventSchema } from "../events.ts";
import { GrantStateSchema } from "../grant.ts";
import { HashSchema } from "../hash.ts";
import {
  DeclarationIdListSchema,
  DeclarationIdSchema,
  DeviceSubjectSchema,
  PersonSubjectSchema,
} from "../identifiers.ts";
import { MERGE_CONFLICT_KINDS } from "../merge.ts";
import { ConsentProofSchema } from "../proof.ts";
import { TimestampSchema } from "../time.ts";

const receipt = v.pipe(v.string(), v.minLength(1), v.maxLength(2048));

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/consents`: one `consent` record, the
 * proof of consent it names, and the middleware's receipt over the record. Core verifies the
 * receipt (`verifyConsentReceipt`) and the proof (`verifyConsentProof`) before it stores them.
 */
export const ConsentRequestSchema = v.strictObject({
  event: v.pipe(
    EventSchema,
    v.check((event) => event.type === "consent", "Expected a consent record"),
  ),
  proof: ConsentProofSchema,
  receipt,
});
/** Request body of `POST /v1/apps/{app}/consents`. */
export type ConsentRequest = v.InferOutput<typeof ConsentRequestSchema>;

/**
 * Valibot schema for the response of `POST /v1/apps/{app}/consents`: the record's ID, whether it
 * was new, and the party's consent state with it.
 */
export const ConsentResponseSchema = v.object({
  id: HashSchema,
  status: v.picklist(["stored", "duplicate"]),
  state: ConsentStateSchema,
});
/** Response body of `POST /v1/apps/{app}/consents`. */
export type ConsentResponse = v.InferOutput<typeof ConsentResponseSchema>;

/**
 * Valibot schema for the response of `GET /v1/apps/{app}/consents/{id}/proof`: the proof kept
 * beside the record and the receipt. Removed with the record on erasure.
 */
export const ConsentProofResponseSchema = v.object({
  id: HashSchema,
  proof: ConsentProofSchema,
  receipt,
});
/** Response body of `GET /v1/apps/{app}/consents/{id}/proof`. */
export type ConsentProofResponse = v.InferOutput<typeof ConsentProofResponseSchema>;

/**
 * Valibot schema for the response of `GET /v1/apps/{app}/subjects/{subject}/consent`: the
 * party's consent state against the policy version in force, with its digest.
 */
export const ConsentStateResponseSchema = ConsentStateSchema;
/** Response body of `GET /v1/apps/{app}/subjects/{subject}/consent`. */
export type ConsentStateResponse = v.InferOutput<typeof ConsentStateResponseSchema>;

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/merges`: the two identities and the time
 * of the merge. `answer` carries the user's answers to the conflicts of an earlier response: a
 * consent record made with `mergeAnswerRecord`, its proof and its receipt.
 */
export const MergeRequestSchema = v.strictObject({
  anonymous: DeviceSubjectSchema,
  account: PersonSubjectSchema,
  occurredAt: TimestampSchema,
  answer: v.exactOptional(ConsentRequestSchema),
});
/** Request body of `POST /v1/apps/{app}/merges`. */
export type MergeRequest = v.InferOutput<typeof MergeRequestSchema>;

/** Valibot schema for one conflict of a merge. */
export const MergeConflictSchema = v.object({
  declaration: DeclarationIdSchema,
  kind: v.picklist(MERGE_CONFLICT_KINDS),
  anonymous: GrantStateSchema,
  account: GrantStateSchema,
});

/**
 * Valibot schema for the response of `POST /v1/apps/{app}/merges`:
 *
 * - `merged`: the merge is recorded. `events` are the records core stored for the account (the
 *   `merged` record, and the consent of the answers if there were conflicts); `state` is the
 *   account's consent state with them. A repeated request for the same pair answers the same.
 * - `conflict`: nothing is recorded. The middleware asks the user about each conflict and sends
 *   the request again with `answer`. `carry` names what will be carried whatever the answers are.
 */
export const MergeResponseSchema = v.variant("status", [
  v.object({
    status: v.literal("merged"),
    events: v.array(StoredEventSchema),
    state: ConsentStateSchema,
  }),
  v.object({
    status: v.literal("conflict"),
    conflicts: v.array(MergeConflictSchema),
    carry: DeclarationIdListSchema,
  }),
]);
/** Response body of `POST /v1/apps/{app}/merges`. */
export type MergeResponse = v.InferOutput<typeof MergeResponseSchema>;
