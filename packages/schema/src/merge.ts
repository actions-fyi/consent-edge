/**
 * Identity merge: an anonymous visitor signs in (protocol §7, "Identity merge").
 */
import type { EventInput, StoredEvent } from "./events.ts";
import type { Origin } from "./enums.ts";
import { canConsent } from "./entitlements.ts";
import { computeGrant, type Grant, type GrantState } from "./grant.ts";
import type { Hash } from "./hash.ts";
import {
  declarationPurpose,
  subjectKind,
  type DeclarationId,
  type PurposeId,
  type SubjectId,
} from "./identifiers.ts";
import type { PolicyVersion } from "./policy-version.ts";
import type { Timestamp } from "./time.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Why the two sides cannot be merged without asking. */
export const MERGE_CONFLICT_KINDS = [
  /** One side holds a standing withdrawal, the other a grant. */
  "withdrawal_against_grant",
  /** The standing grants of the two sides name different policy versions. */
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
  purpose: PurposeId;
  /** The references of the anonymous side's deciding `granted` event, kept as they are. */
  revision: number;
  version: number;
  policy: Hash;
  section: Hash;
  /** The ID of that event. */
  event: Hash;
}

/** The result of {@link mergeConsent}. */
export type MergeResult =
  | {
      status: "merged";
      /** The grants to record for the account. */
      carry: CarriedGrant[];
      /** The account's state per optional declaration once `carry` is recorded. */
      grants: Record<DeclarationId, GrantState>;
    }
  | {
      status: "conflict";
      /** What to ask the user, sorted by declaration. */
      conflicts: MergeConflict[];
      /** The grants that are carried whatever the answers are. */
      carry: CarriedGrant[];
    };

/** What {@link mergeConsent} needs of the policy version in force. */
export type MergePolicy = Pick<PolicyVersion, "app" | "declarations">;

type GrantedEvent = Extract<StoredEvent, { type: "granted" }>;

interface Side {
  grant: Grant;
  /** The deciding event when the state is `granted`. */
  standing: GrantedEvent | undefined;
}

function side(events: readonly StoredEvent[], purpose: PurposeId, revision: number, skew?: number) {
  const grant = computeGrant(events, {
    purpose,
    currentRevision: revision,
    ...(skew === undefined ? {} : { skewWindowMs: skew }),
  });
  const decider =
    grant.state === "granted" ? events.find((event) => event.id === grant.event) : undefined;
  const result: Side = {
    grant,
    standing: decider?.type === "granted" ? decider : undefined,
  };
  return result;
}

/**
 * Decides what an identity merge carries from an anonymous visitor to an account, or what the
 * user must be asked first (protocol §7). Pure; it records nothing.
 *
 * Only optional declarations of the current policy whose owner is a person take part. For each,
 * both sides' grants are computed as in `computeGrant`, against the declaration's current
 * revision. A grant that is `outdated` is not a grant.
 *
 * 1. Only positives are carried: a grant of the anonymous side that the account lacks. Nothing
 *    else moves. "Never chosen" (`none`) is not a refusal, and the anonymous side's withdrawals
 *    are not carried.
 * 2. A standing withdrawal on one side and a grant on the other is always a conflict
 *    (`withdrawal_against_grant`).
 * 3. The policy versions of a side are the `version`s its standing grants name. If both sides
 *    have standing grants and these name one and the same version, the grants are merged
 *    inclusively without asking. If they name more than one version, every grant that would be
 *    carried is a conflict instead (`different_versions`). If the account has no standing grant,
 *    there is nothing to compare and the grants are carried.
 *
 * With no conflict the result is `merged`. Otherwise it is `conflict`: the user is asked about
 * each conflict, and the answers are recorded as new consents that supersede both sides
 * ({@link mergeEvents}).
 */
export function mergeConsent(
  anonymousRecords: Iterable<StoredEvent>,
  accountRecords: Iterable<StoredEvent>,
  currentPolicy: MergePolicy,
  options: { skewWindowMs?: number } = {},
): MergeResult {
  const anonymous = [...anonymousRecords];
  const account = [...accountRecords];
  const declarations = currentPolicy.declarations
    .filter((declaration) => declaration.optional && canConsent(declaration.owner, "device"))
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const rows = declarations.map((declaration) => {
    const purpose = declarationPurpose(currentPolicy.app, declaration.id);
    return {
      declaration,
      purpose,
      a: side(anonymous, purpose, declaration.revision, options.skewWindowMs),
      b: side(account, purpose, declaration.revision, options.skewWindowMs),
    };
  });

  const versions = (pick: (row: (typeof rows)[number]) => Side): Set<number> =>
    new Set(rows.flatMap((row) => pick(row).standing?.version ?? []));
  const anonymousVersions = versions((row) => row.a);
  const accountVersions = versions((row) => row.b);
  const differentVersions =
    anonymousVersions.size > 0 &&
    accountVersions.size > 0 &&
    new Set([...anonymousVersions, ...accountVersions]).size > 1;

  const conflicts: MergeConflict[] = [];
  const carry: CarriedGrant[] = [];
  const grants: Record<DeclarationId, GrantState> = {};
  for (const { declaration, purpose, a, b } of rows) {
    const states = { anonymous: a.grant.state, account: b.grant.state };
    grants[declaration.id] = b.grant.state;
    if (
      (a.grant.state === "withdrawn" && b.standing) ||
      (a.standing && b.grant.state === "withdrawn")
    ) {
      conflicts.push({ declaration: declaration.id, kind: "withdrawal_against_grant", ...states });
    } else if (a.standing && !b.standing) {
      if (differentVersions) {
        conflicts.push({ declaration: declaration.id, kind: "different_versions", ...states });
      } else {
        carry.push({
          declaration: declaration.id,
          purpose,
          revision: a.standing.revision,
          version: a.standing.version,
          policy: a.standing.policy,
          section: a.standing.section,
          event: a.standing.id,
        });
        grants[declaration.id] = "granted";
      }
    }
  }
  return conflicts.length === 0
    ? { status: "merged", carry, grants }
    : { status: "conflict", conflicts, carry };
}

/** The user's answer to one {@link MergeConflict}. */
export interface MergeAnswer {
  declaration: DeclarationId;
  choice: "granted" | "withdrawn";
}

/** Input of {@link mergeEvents}. */
export interface MergeEventsInput {
  /** The account: a person subject. */
  account: SubjectId;
  /** The anonymous visitor: a device subject. */
  anonymous: SubjectId;
  /** The result of {@link mergeConsent} for the two. */
  result: MergeResult;
  /** One answer per conflict. Needed exactly when the result is a conflict. */
  answers?: readonly MergeAnswer[];
  /** The policy version in force: the answers are consents for it. */
  current: Pick<PolicyVersion, "app" | "number" | "root" | "declarations">;
  occurredAt: Timestamp;
  origin: Origin;
}

/**
 * The events that record an identity merge (protocol §7), all for the account, all at
 * `occurredAt`, with the account's person as the actor:
 *
 * 1. One `merged` event that links the anonymous visitor to the account.
 * 2. One `granted` event per carried grant, with the references of the visitor's own consent.
 * 3. One `granted` or `withdrawn` event per answered conflict, for the current policy version.
 *    Being the latest records of the account, they supersede what both sides said before.
 *
 * Nothing earlier is rewritten, and nothing is recorded for the visitor. Throws a `TypeError`
 * when the subjects have the wrong kinds, or when the answers do not match the conflicts one to
 * one.
 */
export function mergeEvents(input: MergeEventsInput): EventInput[] {
  if (subjectKind(input.account) !== "person" || subjectKind(input.anonymous) !== "device") {
    throw new TypeError("A merge links a device subject to a person subject");
  }
  const conflicts = input.result.status === "conflict" ? input.result.conflicts : [];
  const answers = new Map((input.answers ?? []).map((answer) => [answer.declaration, answer]));
  if (
    answers.size !== conflicts.length ||
    answers.size !== (input.answers ?? []).length ||
    conflicts.some((conflict) => !answers.has(conflict.declaration))
  ) {
    throw new TypeError("Expected exactly one answer per conflict");
  }
  const common = {
    v: PROTOCOL_VERSION,
    subject: input.account,
    actor: input.account,
    authority: ["consent.manage" as const],
    occurredAt: input.occurredAt,
    origin: input.origin,
  };
  const events: EventInput[] = [{ ...common, type: "merged", from: input.anonymous }];
  for (const grant of input.result.carry) {
    events.push({
      ...common,
      type: "granted",
      purpose: grant.purpose,
      revision: grant.revision,
      version: grant.version,
      policy: grant.policy,
      section: grant.section,
    });
  }
  for (const conflict of conflicts) {
    const declaration = input.current.declarations.find(
      (entry) => entry.id === conflict.declaration,
    );
    const answer = answers.get(conflict.declaration);
    if (!declaration || !answer) throw new TypeError("A conflict names an unknown declaration");
    events.push({
      ...common,
      type: answer.choice,
      purpose: declarationPurpose(input.current.app, declaration.id),
      revision: declaration.revision,
      version: input.current.number,
      policy: input.current.root,
      section: declaration.block,
    });
  }
  return events;
}
