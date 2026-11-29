/**
 * Policy versions: immutable snapshots of a document for one locale and region (protocol §5).
 */
import * as v from "valibot";
import type { PolicyVersionState } from "./enums.ts";
import { hashCanonical, HashSchema, type Hash } from "./hash.ts";
import { LocaleSchema, RegionSchema } from "./locale.ts";
import { timestampMs, TimestampSchema, type Timestamp } from "./time.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Valibot schema for a document name: a lowercase slug with underscores, e.g. `privacy_notice`. */
export const DocumentSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z][a-z0-9_]{0,63}$/, "Expected a document name such as privacy_notice"),
);

/** Valibot schema for a policy version (protocol §5). Unknown members are rejected. */
export const PolicyVersionSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  document: DocumentSchema,
  locale: LocaleSchema,
  region: RegionSchema,
  sections: v.pipe(v.array(HashSchema), v.minLength(1)),
  manifest: HashSchema,
  catalogue: v.exactOptional(
    v.pipe(v.string(), v.regex(/^[0-9a-f]{7,64}$/, "Expected a commit hash")),
  ),
  effectiveAt: TimestampSchema,
});
/** A policy version (glossary: Policy version; protocol §5). */
export type PolicyVersion = v.InferOutput<typeof PolicyVersionSchema>;
/** A policy version before parsing, with plain strings for hashes. */
export type PolicyVersionInput = v.InferInput<typeof PolicyVersionSchema>;

/** The ID of a policy version: the hash of the object (protocol §5). */
export async function policyVersionId(version: PolicyVersion | PolicyVersionInput): Promise<Hash> {
  return hashCanonical(version);
}

const TRANSITIONS: Readonly<Record<PolicyVersionState, readonly PolicyVersionState[]>> = {
  pending: ["approved", "rejected"],
  approved: ["published"],
  published: [],
  rejected: [],
};

/**
 * True when a policy version may move from one lifecycle state to another (protocol §5):
 * `pending` → `approved` → `published`, or `pending` → `rejected`. `published` and `rejected` are
 * final ("A published version never changes").
 */
export function canTransition(from: PolicyVersionState, to: PolicyVersionState): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * True when an approved version is due for publication: its state is `approved` and `effectiveAt`
 * is not after `now` (protocol §5: "`published` at `effectiveAt`").
 */
export function isDueForPublication(
  state: PolicyVersionState,
  effectiveAt: Timestamp,
  now: Date | number = Date.now(),
): boolean {
  return state === "approved" && timestampMs(effectiveAt) <= new Date(now).getTime();
}
