/**
 * Identity merge: an anonymous visitor signs in (protocol §7, "Identity merge").
 */
import { answersOf } from "./consent.ts";
import type { EventInput, StoredEvent } from "./events.ts";
import type { Origin } from "./enums.ts";
import { canConsent } from "./entitlements.ts";
import { computeGrant, type Grant, type GrantExpiry, type GrantState } from "./grant.ts";
import type { Hash } from "./hash.ts";
import { subjectApp, subjectKind, type DeclarationId, type SubjectId } from "./identifiers.ts";
import type { PolicyVersion } from "./policy-version.ts";
import type { Timestamp } from "./time.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Why the two sides cannot be merged without asking. */
export const MERGE_CONFLICT_KINDS = [
  /** One side holds a standing explicit withdrawal, the other a grant. */
  "withdrawal_against_grant",
  /** The two sides answered different policy versions, and the visitor's grant is not the account's. */
  "different_versions",
] as const;
/** One of {@link MERGE_CONFLICT_KINDS}. */
export type MergeConflictKind = (typeof MERGE_CONFLICT_KINDS)[number];

/** One declaration the user must be asked about. */
export interface MergeConflict {
  declaration: DeclarationId;
  kind: MergeConflictKind;
  /** The anonymous side's state for the declaration. */
  anonymous: GrantState;
  /** The account's state for the declaration. */
  account: GrantState;
}

/** A grant of the anonymous side that the merge carries to the account. */
export interface CarriedGrant {
  declaration: DeclarationId;
  /** The references of the visitor's deciding consent record, kept as they are. */
  revision: number;
  version: number;
  policy: Hash;
  block: Hash;
  /** The ID of that record. */
  consent: Hash;
  /** When it was given. */
  givenAt: Timestamp;
}

/** What a merge says of the visitor's answer: the `answered` member of the merge record. */
export interface MergedAnswer {
  /** The policy version the visitor answered last, and its root hash. */
  version: number;
  policy: Hash;
  /** When the visitor answered it last. */
  at: Timestamp;
  /** Every declaration the visitor was presented with for that version, sorted. */
  presented: DeclarationId[];
  /** The declarations the account takes over as declined, sorted. */
  declined: DeclarationId[];
}

/** What both results of {@link mergeConsent} say. */
interface MergeCommon {
  /**
   * The visitor's answer the merge record carries; `null` when the visitor never answered. With
   * it the account counts as having answered that policy version.
   */
  answered: MergedAnswer | null;
}

/** The result of {@link mergeConsent}. */
export type MergeResult = MergeCommon &
  (
    | {
        status: "merged";
        /** The grants the merge record carries to the account, sorted by declaration. */
        carry: CarriedGrant[];
        /** The account's state per optional declaration once the merge is recorded. */
        grants: Record<DeclarationId, GrantState>;
      }
    | {
        status: "conflict";
        /** What to ask the user, sorted by declaration. */
        conflicts: MergeConflict[];
        /** The grants that are carried whatever the answers are. */
        carry: CarriedGrant[];
      }
  );

/** What {@link mergeConsent} needs of the policy version in force. */
export type MergePolicy = Pick<PolicyVersion, "declarations">;

type ConsentRecord = Extract<StoredEvent, { type: "consent" }>;

interface Side {
  grant: Grant;
  /** The deciding consent record when the state is `granted`. */
  standing: ConsentRecord | undefined;
}

/** The states in which an account has no standing answer of its own for a declaration. */
const NO_STANDING_ANSWER: ReadonlySet<GrantState> = new Set(["none", "outdated", "expired"]);

/** Options of {@link mergeConsent}. */
export interface MergeOptions {
  /** Skew window in milliseconds (protocol §7). */
  skewWindowMs?: number;
  /** The current time and the site's validity. An expired grant is not a grant. */
  expiry?: GrantExpiry | undefined;
}

/**
 * Decides what an identity merge carries from an anonymous visitor to an account, or what the
 * user must be asked first (protocol §7). Pure; it records nothing.
 *
 * Only optional declarations of the current policy whose owner is a person take part. For each,
 * both sides' grants are computed as in `computeGrant`, against the declaration's current
 * revision. Only the state `granted` is a grant, and only `withdrawn` is a refusal: `none`,
 * `declined`, `outdated` and `expired` are neither.
 *
 * 1. A standing withdrawal on one side and a grant on the other is always a conflict
 *    (`withdrawal_against_grant`).
 * 2. Otherwise only positives move: a grant of the visitor that the account lacks. Nothing else
 *    does. The visitor's withdrawals and declined offers are not carried, and what the account
 *    holds is not touched.
 * 3. The policy version of a side is the one it answered last (`answersOf`): that of its latest
 *    `consent` record, or of the answer an earlier merge carried. If both sides have one and the
 *    two differ, every grant that rule 2 would carry is a conflict instead
 *    (`different_versions`). If they are the same, or a side has none, the grants are carried
 *    without asking.
 *
 * The result also carries the visitor's answer (`answered`): the policy version it answered
 * last, its root hash, when, what the visitor was presented with for that version, and what the
 * account takes over as declined. That is a declaration the visitor was presented with for that
 * version and declined, where the account has no standing answer of its own (its state is
 * `none`, `outdated` or `expired`). With the merge record the account counts as having answered
 * that version, so what the visitor declined stays declined and is not asked again. This is
 * not a refusal that moves: a decline never stands against a grant of the account.
 *
 * With no conflict the result is `merged`. Otherwise it is `conflict`: the user is asked about
 * each conflict, and the answers are recorded as a new consent that supersedes both sides
 * ({@link mergeAnswerRecord}). In both cases {@link mergeRecord} makes the merge record.
 */
export function mergeConsent(
  anonymousRecords: Iterable<StoredEvent>,
  accountRecords: Iterable<StoredEvent>,
  currentPolicy: MergePolicy,
  options: MergeOptions = {},
): MergeResult {
  const anonymous = [...anonymousRecords];
  const account = [...accountRecords];
  const side = (events: readonly StoredEvent[], id: DeclarationId, revision: number): Side => {
    const grant = computeGrant(events, {
      declaration: id,
      currentRevision: revision,
      expiry: options.expiry,
      ...(options.skewWindowMs === undefined ? {} : { skewWindowMs: options.skewWindowMs }),
    });
    const decider =
      grant.state === "granted" ? events.find((event) => event.id === grant.event) : undefined;
    return { grant, standing: decider?.type === "consent" ? decider : undefined };
  };

  const answer = answersOf(anonymous).at(-1);
  const presented = answer
    ? [
        ...new Set(
          answersOf(anonymous)
            .filter((entry) => entry.version === answer.version)
            .flatMap((entry) => entry.presented),
        ),
      ].toSorted()
    : [];
  const declined: DeclarationId[] = [];
  const anonymousVersion = answer?.version;
  const accountVersion = answersOf(account).at(-1)?.version;
  const differentVersions =
    anonymousVersion !== undefined &&
    accountVersion !== undefined &&
    anonymousVersion !== accountVersion;

  const conflicts: MergeConflict[] = [];
  const carry: CarriedGrant[] = [];
  const grants: Record<DeclarationId, GrantState> = {};
  const declarations = currentPolicy.declarations
    .filter((declaration) => declaration.optional && canConsent(declaration.owner, "device"))
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const declaration of declarations) {
    const { id } = declaration;
    const a = side(anonymous, id, declaration.revision);
    const b = side(account, id, declaration.revision);
    const states = { anonymous: a.grant.state, account: b.grant.state };
    grants[id] = b.grant.state;
    if (
      (a.grant.state === "withdrawn" && b.grant.state === "granted") ||
      (a.grant.state === "granted" && b.grant.state === "withdrawn")
    ) {
      conflicts.push({ declaration: id, kind: "withdrawal_against_grant", ...states });
    } else if (a.standing && b.grant.state !== "granted") {
      if (differentVersions) {
        conflicts.push({ declaration: id, kind: "different_versions", ...states });
        continue;
      }
      const offered = a.standing.offered[id];
      if (!offered) continue;
      carry.push({
        declaration: id,
        revision: offered.revision,
        version: a.standing.version,
        policy: a.standing.policy,
        block: offered.block,
        consent: a.standing.id,
        givenAt: a.standing.occurredAt,
      });
      grants[id] = "granted";
    } else if (
      a.grant.state === "declined" &&
      NO_STANDING_ANSWER.has(b.grant.state) &&
      presented.includes(id)
    ) {
      declined.push(id);
      grants[id] = "declined";
    }
  }
  const answered: MergedAnswer | null = answer
    ? { version: answer.version, policy: answer.policy, at: answer.at, presented, declined }
    : null;
  return conflicts.length === 0
    ? { status: "merged", carry, grants, answered }
    : { status: "conflict", conflicts, carry, answered };
}

function checkSides(account: SubjectId, anonymous: SubjectId): string {
  const app = subjectApp(account);
  if (subjectKind(account) !== "person" || subjectKind(anonymous) !== "device" || !app) {
    throw new TypeError("A merge links a device subject to a person subject");
  }
  return app;
}

/** Input of {@link mergeRecord}. */
export interface MergeRecordInput {
  /** The account: a person subject. */
  account: SubjectId;
  /** The anonymous visitor: a device subject. */
  anonymous: SubjectId;
  /** The result of {@link mergeConsent} for the two. */
  result: MergeResult;
  occurredAt: Timestamp;
  origin: Origin;
}

/**
 * The record of an identity merge (protocol §7): one `merged` event for the account, with the
 * account's person as the actor, that links the anonymous visitor, names the grants carried and
 * carries the visitor's answer (`answered`), if it gave one.
 * Nothing earlier is rewritten, and nothing is recorded for the visitor. Throws a `TypeError`
 * when the subjects have the wrong kinds.
 */
export function mergeRecord(input: MergeRecordInput): Extract<EventInput, { type: "merged" }> {
  const app = checkSides(input.account, input.anonymous);
  const carried: Extract<EventInput, { type: "merged" }>["carried"] = {};
  for (const { declaration, ...grant } of input.result.carry) carried[declaration] = grant;
  return {
    v: PROTOCOL_VERSION,
    type: "merged",
    app,
    subject: input.account,
    actor: input.account,
    authority: ["consent.manage"],
    occurredAt: input.occurredAt,
    origin: input.origin,
    from: input.anonymous,
    carried,
    ...(input.result.answered === null ? {} : { answered: input.result.answered }),
  };
}

/** The user's answer to one {@link MergeConflict}. */
export interface MergeAnswer {
  declaration: DeclarationId;
  /** True to allow the declaration. */
  granted: boolean;
}

/** Input of {@link mergeAnswerRecord}. */
export interface MergeAnswerInput {
  /** The account: a person subject. */
  account: SubjectId;
  /** The conflicts of the merge. */
  conflicts: readonly MergeConflict[];
  /** One answer per conflict. */
  answers: readonly MergeAnswer[];
  /** The policy version in force: the answer is a consent for it. */
  current: Pick<PolicyVersion, "number" | "root" | "declarations">;
  /** The hash of the proof of consent the merge prompt recorded (`hashProof`). */
  proof: Hash | string;
  /** Not before the merge record's time. */
  occurredAt: Timestamp;
  origin: Origin;
  context?: Extract<EventInput, { type: "consent" }>["context"];
}

/**
 * The consent that records the user's answers to the conflicts of a merge (protocol §7): one
 * `consent` event for the account and the current policy version that offers and presents
 * exactly the conflicting declarations and grants those the user allowed. Being the latest record of the
 * account for these declarations, it supersedes what both sides said before. Throws a
 * `TypeError` when the answers do not match the conflicts one to one or a conflict names a
 * declaration the current version does not have.
 */
export function mergeAnswerRecord(
  input: MergeAnswerInput,
): Extract<EventInput, { type: "consent" }> {
  const app = subjectApp(input.account);
  if (subjectKind(input.account) !== "person" || !app) {
    throw new TypeError("The answers are recorded for a person subject");
  }
  const answers = new Map(input.answers.map((answer) => [answer.declaration, answer.granted]));
  if (
    input.conflicts.length === 0 ||
    answers.size !== input.conflicts.length ||
    answers.size !== input.answers.length ||
    input.conflicts.some((conflict) => !answers.has(conflict.declaration))
  ) {
    throw new TypeError("Expected exactly one answer per conflict");
  }
  const offered: Extract<EventInput, { type: "consent" }>["offered"] = {};
  for (const conflict of input.conflicts) {
    const declaration = input.current.declarations.find(
      (entry) => entry.id === conflict.declaration,
    );
    if (!declaration) throw new TypeError("A conflict names an unknown declaration");
    offered[declaration.id] = { revision: declaration.revision, block: declaration.block };
  }
  return {
    v: PROTOCOL_VERSION,
    type: "consent",
    app,
    subject: input.account,
    actor: input.account,
    authority: ["consent.manage"],
    occurredAt: input.occurredAt,
    origin: input.origin,
    ...(input.context === undefined ? {} : { context: input.context }),
    version: input.current.number,
    policy: input.current.root,
    offered,
    granted: [...answers]
      .filter(([, granted]) => granted)
      .map(([id]) => id)
      .toSorted(),
    presented: Object.keys(offered).toSorted(),
    proof: input.proof,
  };
}
