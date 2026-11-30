/**
 * Policy versions: each content an app served, or an administrator authored, with its lifecycle
 * (protocol §6).
 */
import * as v from "valibot";
import {
  PolicySourceSchema,
  PolicyVersionStateSchema,
  TierSchema,
  type PolicyVersionState,
} from "./enums.ts";
import { AddedCategorySchema } from "./category.ts";
import { HashSchema, type Hash } from "./hash.ts";
import { AppSlugSchema } from "./identifiers.ts";
import { LocaleSchema } from "./locale.ts";
import { DeclarationSnapshotSchema } from "./policy-hash.ts";
import { timestampMs, TimestampSchema, type Timestamp } from "./time.ts";
import { VariableValuesSchema } from "./template.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Valibot schema for the number of a policy version: 1, 2, 3, … per app. */
export const PolicyVersionNumberSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

/**
 * Valibot schema for a policy version (protocol §6): one content of an app's policy, the number
 * core gave it, its hashes, the variable values it was approved with and where it stands in its
 * lifecycle. The text itself is kept beside it (`PolicyVersionRecord`).
 */
export const PolicyVersionSchema = v.object({
  v: v.literal(PROTOCOL_VERSION),
  app: AppSlugSchema,
  /** Given by core: one more than the app's last version. */
  number: PolicyVersionNumberSchema,
  /** `served`: read from the app. `authored`: written in the admin dashboard. */
  source: PolicySourceSchema,
  locale: LocaleSchema,
  /** The root policy hash of the content, without consentedge's own section. */
  root: HashSchema,
  /** The categories the content adds. */
  categories: v.array(AddedCategorySchema),
  /** The declarations of the content, sorted by ID: canonical definition and block hash. */
  declarations: v.array(DeclarationSnapshotSchema),
  /** The version of consentedge's own section the policy is served with. */
  ownSection: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  /** The values of the policy's variables at approval; `null` until then. */
  variables: v.nullable(VariableValuesSchema),
  state: PolicyVersionStateSchema,
  /** Tier of the change against the version it was compared with when it was created. */
  tier: TierSchema,
  /** The number of that version; `null` for the app's first. */
  comparedWith: v.nullable(PolicyVersionNumberSchema),
  /** When core first saw the content, or when it was authored. */
  createdAt: TimestampSchema,
  approvedAt: v.nullable(TimestampSchema),
  /** From when the version is in force. Set at approval. */
  effectiveAt: v.nullable(TimestampSchema),
});
/** A policy version (glossary: Policy version; protocol §6). */
export type PolicyVersion = v.InferOutput<typeof PolicyVersionSchema>;

const TRANSITIONS: Readonly<Record<PolicyVersionState, readonly PolicyVersionState[]>> = {
  pending: ["approved", "rejected", "superseded"],
  approved: ["in_force", "rejected", "superseded"],
  in_force: ["superseded"],
  rejected: [],
  superseded: [],
};

/**
 * True when a policy version may move from one lifecycle state to another (protocol §6):
 * `pending` → `approved` → `in_force`; `pending` → `rejected`; `approved` → `rejected` while
 * the version waits for its date (the approval is taken back); and `superseded` from any of the
 * first three, when a later version takes its place. `rejected` and `superseded` are final.
 */
export function canTransition(from: PolicyVersionState, to: PolicyVersionState): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * True when an approved version is due to come into force: its state is `approved` and
 * `effectiveAt` is not after `now` (protocol §6).
 */
export function isDueToComeIntoForce(
  state: PolicyVersionState,
  effectiveAt: Timestamp | null,
  now: Date | number = Date.now(),
): boolean {
  return (
    state === "approved" &&
    effectiveAt !== null &&
    timestampMs(effectiveAt) <= new Date(now).getTime()
  );
}

/**
 * True when content with this root is a new version of the app's policy (protocol §6): there is
 * no version yet, or the latest one (the highest number, whatever its state) has another root.
 * Content the app served before and serves again after something else is a new version.
 */
export function isNewPolicyContent(latest: { root: Hash } | null | undefined, root: Hash): boolean {
  return !latest || latest.root !== root;
}

/**
 * The number of an app's next policy version (protocol §6): one more than its latest, 1 for the
 * first. Numbers are given by core, never reused, and no version is ever discarded.
 */
export function nextPolicyVersionNumber(latest: { number: number } | null | undefined): number {
  return (latest?.number ?? 0) + 1;
}

/**
 * The variables an approval lacks (protocol §6): the names the policy uses (`policyVariables`)
 * that `values` has no own value for, sorted. A version is approved only when this is empty.
 */
export function missingVariables(
  used: readonly string[],
  values: Readonly<Record<string, string>>,
): string[] {
  return used.filter((name) => !Object.hasOwn(values, name)).toSorted();
}
