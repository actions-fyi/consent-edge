/**
 * Comparing two policies: what changed per declaration, and how much it weighs (protocol §5).
 */
import { hashBlock } from "./block.ts";
import type { Policy } from "./declaration.ts";
import { durationSeconds } from "./duration.ts";
import type { Tier } from "./enums.ts";
import type { DeclarationId } from "./identifiers.ts";
import { snapshotDeclarations, type DeclarationSnapshot } from "./policy-hash.ts";
import { maxTier, tierAtLeast } from "./tiers.ts";

/** Why a change has the tier it has. One code per row of the table in protocol §5. */
export const CHANGE_CODES = [
  // editorial
  "text_changed",
  "declaration_narrowed",
  "declaration_detail_changed",
  "declaration_removed",
  // additive, or breaking on an optional declaration
  "recipient_added",
  "host_added",
  "data_item_added",
  "operation_added",
  "cookie_pattern_added",
  "storage_pattern_added",
  // additive
  "declaration_added",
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
  "revision_raised_without_breaking_change",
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

/** How one declaration differs between the two policies. */
export interface DeclarationChange {
  declaration: DeclarationId;
  /** Whether the declaration is in both policies, and if so whether anything differs. */
  status: "unchanged" | "changed" | "added" | "removed";
  /** `unchanged`, or the tier of the change. */
  change: "unchanged" | Tier;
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
  /**
   * The optional declarations whose change is breaking: grants for them read `outdated`, and
   * the parties must be asked again (protocol §7).
   */
  askAgain: DeclarationId[];
  /** True when the tier is `additive` or `breaking`: the parties are shown a notice. */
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

  if (previous.block !== next.block) push("editorial", "text_changed");

  const narrowed =
    (!previous.optional && next.optional) ||
    retentionSeconds(next) < retentionSeconds(previous) ||
    added(next.recipients, previous.recipients).length > 0 ||
    added(next.hosts, previous.hosts).length > 0 ||
    added(next.cookies, previous.cookies).length > 0 ||
    added(next.storage, previous.storage).length > 0 ||
    Object.entries(previous.data).some(
      ([item, operations]) => added(next.data[item] ?? [], operations).length > 0,
    );
  if (narrowed) push("editorial", "declaration_narrowed");

  const detailChanged =
    previous.category !== next.category ||
    !sameSet(previous.dependsOn, next.dependsOn) ||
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
  if (!breakingChange && next.revision > previous.revision) {
    errors.push({
      code: "revision_raised_without_breaking_change",
      declaration,
      message: `Revision of ${declaration} was raised without a breaking change; a revision is raised only by a breaking change`,
    });
  }
  return errors;
}

/**
 * Compares the declarations of two policies and classifies the change of each (protocol §5).
 * Pass `null` when there was no policy before; every declaration is then new.
 *
 * It works on snapshots (definition and block hash), so a lock file or a policy version is
 * enough; the texts are not needed. The result lists every declaration of either side with
 * `unchanged`, `editorial`, `additive` or `breaking`, the reasons, the violations of the revision
 * rules, and the optional declarations whose parties must be asked again.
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

  for (const id of [...new Set([...before.keys(), ...after.keys()])].toSorted(compare)) {
    const old = before.get(id);
    const current = after.get(id);
    let status: DeclarationChange["status"];
    let reasons: ChangeReason[];
    if (old && current) {
      reasons = diffDeclaration(old, current);
      errors.push(...revisionErrors(old, current, reasons));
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
    askAgain: declarations
      .filter(
        (declaration) =>
          declaration.change === "breaking" && after.get(declaration.declaration)?.optional,
      )
      .map((declaration) => declaration.declaration),
    notice: tierAtLeast(tier, "additive"),
  };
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
  const outline = async (policy: Policy): Promise<string> => {
    const parts = await Promise.all(
      policy.body.map(async (part) =>
        "text" in part ? await hashBlock(part.text) : `#${part.declaration}`,
      ),
    );
    return [policy.locale, ...parts].join("\n");
  };
  if ((await outline(previous)) !== (await outline(next))) {
    result.text = "editorial";
    result.changed = true;
  }
  return result;
}
