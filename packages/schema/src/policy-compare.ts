/**
 * Comparing two policies: what changed per declaration, and how much it weighs (protocol §5).
 */
import { hashBlock } from "./block.ts";
import { baseCategory } from "./category.ts";
import type { Policy } from "./declaration.ts";
import { deletionRuleKey, type DeletionRule } from "./deletion.ts";
import { durationSeconds } from "./duration.ts";
import type { Tier } from "./enums.ts";
import type { DeclarationId } from "./identifiers.ts";
import { jurisdictionWithin } from "./jurisdiction.ts";
import { snapshotDeclarations, type DeclarationSnapshot } from "./policy-hash.ts";
import { maxTier, tierAtLeast } from "./tiers.ts";
import { zonesWithin } from "./zones.ts";

/** Why a change has the tier it has. One code per row of the table in protocol §5. */
export const CHANGE_CODES = [
  // editorial
  "text_changed",
  "declaration_narrowed",
  "declaration_detail_changed",
  "declaration_removed",
  "deletion_text_changed",
  // additive, or breaking on an optional declaration
  "recipient_added",
  "host_added",
  "script_pattern_added",
  "jurisdiction_widened",
  "data_item_added",
  "operation_added",
  "cookie_pattern_added",
  "storage_pattern_added",
  "zone_widened",
  // additive
  "declaration_added",
  "category_changed",
  "deletion_changed",
  // breaking
  "owner_changed",
  "optional_made_required",
  "retention_lengthened",
  "revision_raised",
  "declaration_readded",
] as const;
/** One of {@link CHANGE_CODES}. */
export type ChangeCode = (typeof CHANGE_CODES)[number];

/** One detected change and the tier it has. */
export interface ChangeReason {
  tier: Tier;
  code: ChangeCode;
  declaration: DeclarationId;
  /** What was added, e.g. the recipient, the pattern or `item:operation`. */
  subject?: string;
}

/** Codes of the rule violations a comparison reports. */
export const CHANGE_ERROR_CODES = [
  "app_mismatch",
  "breaking_without_revision",
  "revision_decreased",
  "revision_not_above_history",
] as const;
/** One of {@link CHANGE_ERROR_CODES}. */
export type ChangeErrorCode = (typeof CHANGE_ERROR_CODES)[number];

/** A violation of the revision rules (protocol §5; glossary: Revision). */
export interface ChangeError {
  code: ChangeErrorCode;
  declaration?: DeclarationId;
  message: string;
}

/** Codes of what a comparison points out without it being a violation. */
export const CHANGE_NOTE_CODES = [
  /**
   * The revision was raised and nothing in the declaration itself is breaking. That is allowed:
   * the repository raises a revision when a data path changed, which the declaration does not
   * show.
   */
  "revision_raised_without_breaking_change",
] as const;
/** One of {@link CHANGE_NOTE_CODES}. */
export type ChangeNoteCode = (typeof CHANGE_NOTE_CODES)[number];

/** Something a comparison points out to the reader. It does not stand in the way of approval. */
export interface ChangeNote {
  code: ChangeNoteCode;
  declaration: DeclarationId;
  message: string;
}

/** How one declaration differs between the two policies. */
export interface DeclarationChange {
  declaration: DeclarationId;
  /** Whether the declaration is in both policies, and if so whether anything differs. */
  status: "unchanged" | "changed" | "added" | "removed";
  /** `unchanged`, or the tier of the change. */
  change: "unchanged" | Tier;
  /** Whether the declaration is optional: in the new policy, or in the old one if it was removed. */
  optional: boolean;
  reasons: ChangeReason[];
}

/** The result of {@link compareDeclarations} and {@link comparePolicies}. */
export interface PolicyComparison {
  /** The tier of the whole change. `editorial` when nothing in the table applies. */
  tier: Tier;
  /** True when anything differs: a declaration, or the free text. */
  changed: boolean;
  /** Every declaration of either policy, sorted by ID. */
  declarations: DeclarationChange[];
  /**
   * The text outside the declarations and the order of the parts: `editorial` when they differ.
   * Always `unchanged` from {@link compareDeclarations}, which does not see them.
   */
  text: "unchanged" | "editorial";
  /** All reasons, in declaration order. */
  reasons: ChangeReason[];
  /** Rule violations. The policy must not be approved while there are any. */
  errors: ChangeError[];
  /** What the reader should know and no rule forbids, in declaration order. */
  notes: ChangeNote[];
  /**
   * The optional declarations whose change is breaking: grants for them read `outdated`, and
   * the parties must be asked again (protocol §7).
   */
  askAgain: DeclarationId[];
  /** True when the tier is `additive` or `breaking`. */
  notice: boolean;
}

/** What the comparison knows beyond the two policies. */
export interface CompareOptions {
  /**
   * The highest revision each declaration of the app ever had in a version in force, including
   * declarations no policy has any more. A declaration that comes back must start above it, so
   * that a consent given for an earlier scope does not come back to life.
   */
  history?: Readonly<Record<string, number>> | undefined;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function added<T>(previous: readonly T[], next: readonly T[]): T[] {
  const before = new Set(previous);
  return next.filter((value) => !before.has(value));
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && added(a, b).length === 0;
}

function retentionSeconds(declaration: DeclarationSnapshot): number {
  // No retention means no declared limit, which is longer than any limit.
  return declaration.retention === undefined ? Infinity : durationSeconds(declaration.retention);
}

/** The method of each deletion rule by its key, and its text and link. */
function deletionIndex(rules: readonly DeletionRule[]): Map<string, { how: string; rest: string }> {
  return new Map(
    rules.map((rule) => [
      deletionRuleKey(rule),
      { how: rule.how, rest: `${rule.text}\n${rule.how === "user" ? (rule.link ?? "") : ""}` },
    ]),
  );
}

function diffDeclaration(previous: DeclarationSnapshot, next: DeclarationSnapshot): ChangeReason[] {
  const reasons: ChangeReason[] = [];
  const declaration = next.id;
  const push = (tier: Tier, code: ChangeCode, subject?: string): void => {
    reasons.push(
      subject === undefined ? { tier, code, declaration } : { tier, code, declaration, subject },
    );
  };
  /** Widening needs a new consent where consent is what permits the declaration. */
  const widening: Tier = next.optional ? "breaking" : "additive";

  if (previous.owner !== next.owner) push("breaking", "owner_changed");
  if (previous.optional && !next.optional) push("breaking", "optional_made_required");
  if (retentionSeconds(next) > retentionSeconds(previous)) push("breaking", "retention_lengthened");
  if (next.revision > previous.revision) push("breaking", "revision_raised");

  for (const recipient of added(previous.recipients, next.recipients)) {
    push(widening, "recipient_added", recipient);
  }
  for (const host of added(previous.hosts, next.hosts)) push(widening, "host_added", host);
  for (const pattern of added(previous.scripts, next.scripts)) {
    push(widening, "script_pattern_added", pattern);
  }
  if (!jurisdictionWithin(next.jurisdiction, previous.jurisdiction)) {
    push(widening, "jurisdiction_widened");
  }
  if (previous.category !== next.category) push("additive", "category_changed");
  for (const item of Object.keys(next.data).toSorted(compare)) {
    const before = previous.data[item];
    if (before === undefined) {
      push(widening, "data_item_added", item);
    } else {
      for (const operation of added(before, next.data[item] ?? [])) {
        push(widening, "operation_added", `${item}:${operation}`);
      }
    }
  }
  for (const pattern of added(previous.cookies, next.cookies)) {
    push(widening, "cookie_pattern_added", pattern);
  }
  for (const pattern of added(previous.storage, next.storage)) {
    push(widening, "storage_pattern_added", pattern);
  }

  if (!zonesWithin(next.zones, previous.zones)) push(widening, "zone_widened");

  const rulesBefore = deletionIndex(previous.deletion);
  const rulesAfter = deletionIndex(next.deletion);
  for (const key of [...new Set([...rulesBefore.keys(), ...rulesAfter.keys()])].toSorted(compare)) {
    const before = rulesBefore.get(key);
    const after = rulesAfter.get(key);
    if (before?.how !== after?.how) push("additive", "deletion_changed", key);
    else if (before?.rest !== after?.rest) push("editorial", "deletion_text_changed", key);
  }

  if (previous.block !== next.block) push("editorial", "text_changed");

  const narrowed =
    (!previous.optional && next.optional) ||
    retentionSeconds(next) < retentionSeconds(previous) ||
    added(next.recipients, previous.recipients).length > 0 ||
    added(next.hosts, previous.hosts).length > 0 ||
    added(next.scripts, previous.scripts).length > 0 ||
    (!sameSet(previous.jurisdiction, next.jurisdiction) &&
      jurisdictionWithin(next.jurisdiction, previous.jurisdiction) &&
      !jurisdictionWithin(previous.jurisdiction, next.jurisdiction)) ||
    added(next.cookies, previous.cookies).length > 0 ||
    added(next.storage, previous.storage).length > 0 ||
    (!sameSet(previous.zones, next.zones) &&
      zonesWithin(next.zones, previous.zones) &&
      !zonesWithin(previous.zones, next.zones)) ||
    Object.entries(previous.data).some(
      ([item, operations]) => added(next.data[item] ?? [], operations).length > 0,
    );
  if (narrowed) push("editorial", "declaration_narrowed");

  const detailChanged =
    !sameSet(previous.dependsOn, next.dependsOn) ||
    (!sameSet(previous.jurisdiction, next.jurisdiction) &&
      jurisdictionWithin(next.jurisdiction, previous.jurisdiction) &&
      jurisdictionWithin(previous.jurisdiction, next.jurisdiction)) ||
    (!sameSet(previous.zones, next.zones) &&
      zonesWithin(next.zones, previous.zones) &&
      zonesWithin(previous.zones, next.zones)) ||
    (previous.retention !== next.retention &&
      retentionSeconds(previous) === retentionSeconds(next));
  if (detailChanged) push("editorial", "declaration_detail_changed");

  return reasons;
}

function revisionErrors(
  previous: DeclarationSnapshot,
  next: DeclarationSnapshot,
  reasons: ChangeReason[],
): ChangeError[] {
  const errors: ChangeError[] = [];
  const declaration = next.id;
  const breakingChange = reasons.some(
    (reason) => reason.tier === "breaking" && reason.code !== "revision_raised",
  );
  if (next.revision < previous.revision) {
    errors.push({
      code: "revision_decreased",
      declaration,
      message: `Revision of ${declaration} went from ${previous.revision} to ${next.revision}; a revision never decreases`,
    });
  }
  if (breakingChange && next.revision <= previous.revision) {
    errors.push({
      code: "breaking_without_revision",
      declaration,
      message: `${declaration} has a breaking change; its revision must be raised above ${previous.revision}`,
    });
  }
  return errors;
}

/**
 * A raised revision is a new revision of the declaration whatever else changed. Where nothing in
 * the declaration itself is breaking, the comparison says so: a data path changed, or someone
 * raised it by hand.
 */
function revisionNotes(
  previous: DeclarationSnapshot,
  next: DeclarationSnapshot,
  reasons: ChangeReason[],
): ChangeNote[] {
  const breakingChange = reasons.some(
    (reason) => reason.tier === "breaking" && reason.code !== "revision_raised",
  );
  if (breakingChange || next.revision <= previous.revision) return [];
  return [
    {
      code: "revision_raised_without_breaking_change",
      declaration: next.id,
      message: `Revision of ${next.id} was raised and nothing in the declaration itself is breaking; it counts as a new revision`,
    },
  ];
}

/**
 * Compares the declarations of two policies and classifies the change of each (protocol §5).
 * Pass `null` when there was no policy before; every declaration is then new.
 *
 * It works on snapshots (definition and block hash), so a lock file or a policy version is
 * enough; the texts are not needed. The result lists every declaration of either side with
 * `unchanged`, `editorial`, `additive` or `breaking`, the reasons, the violations of the revision
 * rules, the notes, and the optional declarations whose parties must be asked again.
 *
 * A raised revision is always a breaking change of the declaration (`revision_raised`), also
 * when nothing else in it changed.
 */
export function compareDeclarations(
  previous: readonly DeclarationSnapshot[] | null,
  next: readonly DeclarationSnapshot[],
  options: CompareOptions = {},
): PolicyComparison {
  const before = new Map((previous ?? []).map((declaration) => [declaration.id, declaration]));
  const after = new Map(next.map((declaration) => [declaration.id, declaration]));
  const history = options.history ?? {};
  const declarations: DeclarationChange[] = [];
  const errors: ChangeError[] = [];
  const notes: ChangeNote[] = [];

  for (const id of [...new Set([...before.keys(), ...after.keys()])].toSorted(compare)) {
    const old = before.get(id);
    const current = after.get(id);
    let status: DeclarationChange["status"];
    let reasons: ChangeReason[];
    if (old && current) {
      reasons = diffDeclaration(old, current);
      errors.push(...revisionErrors(old, current, reasons));
      notes.push(...revisionNotes(old, current, reasons));
      status = reasons.length === 0 ? "unchanged" : "changed";
    } else if (current) {
      status = "added";
      const highest = Object.hasOwn(history, id) ? history[id] : undefined;
      if (highest === undefined) {
        reasons = [{ tier: "additive", code: "declaration_added", declaration: id }];
      } else {
        reasons = [{ tier: "breaking", code: "declaration_readded", declaration: id }];
        if (current.revision <= highest) {
          errors.push({
            code: "revision_not_above_history",
            declaration: id,
            message: `${id} was in force before at revision ${highest}; declared again, its revision must be above ${highest}`,
          });
        }
      }
    } else {
      status = "removed";
      reasons = [{ tier: "editorial", code: "declaration_removed", declaration: id }];
    }
    declarations.push({
      declaration: id,
      optional: (current ?? old)?.optional ?? false,
      status,
      change: status === "unchanged" ? "unchanged" : maxTier(reasons.map((reason) => reason.tier)),
      reasons,
    });
  }

  const reasons = declarations.flatMap((declaration) => declaration.reasons);
  const tier = maxTier(reasons.map((reason) => reason.tier));
  return {
    tier,
    changed: declarations.some((declaration) => declaration.status !== "unchanged"),
    declarations,
    text: "unchanged",
    reasons,
    errors,
    notes,
    askAgain: declarations
      .filter(
        (declaration) =>
          declaration.change === "breaking" && after.get(declaration.declaration)?.optional,
      )
      .map((declaration) => declaration.declaration),
    notice: tierAtLeast(tier, "additive"),
  };
}

/** What a policy is outside its declarations: locale, added categories, texts and their order. */
async function outline(policy: Policy): Promise<string> {
  const parts = await Promise.all(
    policy.body.map(async (part) =>
      "text" in part ? await hashBlock(part.text) : `#${part.declaration}`,
    ),
  );
  const categories = policy.categories
    .map((category) => `${category.id}=${category.base}=${category.label ?? ""}`)
    .toSorted();
  return [policy.locale, ...categories, ...parts].join("\n");
}

/**
 * Compares two parsed policies (protocol §5): {@link compareDeclarations} over their
 * declarations, plus the text outside the declarations and the order of the parts, whose change
 * is editorial. Reports `app_mismatch` when the policies belong to different apps.
 */
export async function comparePolicies(
  previous: Policy | null,
  next: Policy,
  options: CompareOptions = {},
): Promise<PolicyComparison> {
  const result = compareDeclarations(
    previous ? await snapshotDeclarations(previous) : null,
    await snapshotDeclarations(next),
    options,
  );
  if (!previous) return result;
  if (previous.app !== next.app) {
    result.errors.unshift({
      code: "app_mismatch",
      message: `The policies belong to different apps: ${previous.app} and ${next.app}`,
    });
  }
  // A category that keeps its ID but now behaves like another base category.
  for (const change of result.declarations) {
    const before = previous.declarations.find((entry) => entry.id === change.declaration);
    const after = next.declarations.find((entry) => entry.id === change.declaration);
    if (!before || !after || before.category !== after.category) continue;
    if (
      baseCategory(before.category, previous.categories) ===
      baseCategory(after.category, next.categories)
    ) {
      continue;
    }
    const reason: ChangeReason = {
      tier: "additive",
      code: "category_changed",
      declaration: change.declaration,
    };
    change.reasons.push(reason);
    change.status = "changed";
    change.change = maxTier(change.reasons.map((entry) => entry.tier));
    result.reasons.push(reason);
  }
  result.tier = maxTier(result.reasons.map((reason) => reason.tier));
  result.changed = result.declarations.some((change) => change.status !== "unchanged");
  result.notice = tierAtLeast(result.tier, "additive");
  if ((await outline(previous)) !== (await outline(next))) {
    result.text = "editorial";
    result.changed = true;
  }
  return result;
}
