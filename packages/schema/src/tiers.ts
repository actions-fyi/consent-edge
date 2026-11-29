/**
 * Tiers: the weight of a change between two manifests (protocol §4).
 */
import { durationSeconds } from "./duration.ts";
import { TIERS, type Tier } from "./enums.ts";
import type { PurposeId } from "./identifiers.ts";
import type { Manifest, Purpose } from "./manifest.ts";

/** Why a change has the tier it has. One code per row entry of the table in protocol §4, plus the
 * changes that table lists as editorial or under "Details". */
export type TierReasonCode =
  // editorial
  | "section_text_changed"
  | "declaration_narrowed"
  | "declaration_detail_changed"
  | "purpose_removed"
  | "feature_removed"
  // additive, or breaking on a `consent` purpose
  | "recipient_added"
  | "data_item_added"
  | "operation_added"
  | "cookie_added"
  | "stored_item_added"
  // additive
  | "purpose_added"
  | "feature_added"
  | "feature_extended"
  // breaking
  | "instrument_changed"
  | "optional_made_required"
  | "retention_lengthened"
  | "revision_raised"
  | "class_changed"
  | "owner_changed"
  | "purpose_readded";

/** One detected change and the minimum tier it demands. */
export interface TierReason {
  tier: Tier;
  code: TierReasonCode;
  /** The purpose concerned. Absent for feature changes. */
  purpose?: PurposeId;
  /** The feature concerned, for feature changes. */
  feature?: string;
  /** What was added or changed, e.g. the recipient or `item:operation`. */
  subject?: string;
}

/** Codes of the rule violations {@link computeMinimumTier} reports. */
export type TierErrorCode =
  | "app_mismatch"
  | "breaking_without_revision"
  | "revision_raised_without_breaking_change"
  | "revision_decreased"
  | "revision_not_above_history";

/** A violation of the revision rules (protocol §4; glossary: Revision). */
export interface TierError {
  code: TierErrorCode;
  purpose?: PurposeId;
  message: string;
}

/** The changes to one purpose. */
export interface PurposeTier {
  purpose: PurposeId;
  tier: Tier;
  reasons: TierReason[];
}

/** The result of {@link computeMinimumTier}. */
export interface TierResult {
  /** The minimum tier of the whole change. `editorial` when nothing in the table applies. */
  tier: Tier;
  /** Every purpose that changed, with its own minimum tier and reasons. */
  purposes: PurposeTier[];
  /** All reasons, including those about features. */
  reasons: TierReason[];
  /** Rule violations. The check fails if there are any. */
  errors: TierError[];
  /** Lowering processors that are new, or whose `to` changed. Always flagged for review. */
  review: { loweringProcessors: string[] };
}

/** Negative, zero or positive as `a` is lighter than, equal to or heavier than `b`. */
export function compareTiers(a: Tier, b: Tier): number {
  return TIERS.indexOf(a) - TIERS.indexOf(b);
}

/** The heaviest of the given tiers; `editorial` for none. */
export function maxTier(tiers: Iterable<Tier>): Tier {
  let max: Tier = "editorial";
  for (const tier of tiers) if (compareTiers(tier, max) > 0) max = tier;
  return max;
}

/** True when the declared tier is not below the minimum (protocol §4: "The check fails if…"). */
export function tierAtLeast(declared: Tier, minimum: Tier): boolean {
  return compareTiers(declared, minimum) >= 0;
}

function added<T>(previous: readonly T[] | undefined, next: readonly T[] | undefined): T[] {
  const before = new Set(previous ?? []);
  return (next ?? []).filter((value) => !before.has(value));
}

function sameList(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function retentionSeconds(purpose: Purpose): number {
  // No retention means no declared limit, which is longer than any limit.
  return purpose.retention === undefined ? Infinity : durationSeconds(purpose.retention);
}

/**
 * The data items stores keep for each purpose: `purpose -> items`. A store item that names a
 * purpose widens what is kept for it exactly as a `store` operation in the purpose's `data` does.
 */
function storedItems(manifest: Manifest | null): Map<string, Set<string>> {
  const items = new Map<string, Set<string>>();
  for (const store of manifest?.stores ?? []) {
    for (const [item, purposes] of Object.entries(store.items)) {
      for (const purpose of purposes) {
        const known = items.get(purpose) ?? new Set<string>();
        known.add(item);
        items.set(purpose, known);
      }
    }
  }
  return items;
}

/** What the comparison knows beyond the two manifests. */
export interface TierOptions {
  /**
   * The highest revision ever published for each purpose of the app, including purposes that no
   * manifest declares any more. A purpose that is declared again must start above it: grants are
   * valid for one revision (glossary: Revision), and a consent given for an earlier scope must
   * not come back to life.
   */
  history?: Readonly<Record<string, number>> | undefined;
}

function diffPurpose(
  previous: Purpose,
  next: Purpose,
  storedBefore: ReadonlySet<string>,
  storedAfter: ReadonlySet<string>,
): TierReason[] {
  const reasons: TierReason[] = [];
  const purpose = next.id;
  const push = (tier: Tier, code: TierReasonCode, subject?: string): void => {
    reasons.push(
      subject === undefined ? { tier, code, purpose } : { tier, code, purpose, subject },
    );
  };
  /** Row 2 against row 3: widening is additive unless the instrument is `consent`. */
  const widening: Tier = next.instrument === "consent" ? "breaking" : "additive";

  if (previous.instrument !== next.instrument) push("breaking", "instrument_changed");
  if (previous.class !== next.class) push("breaking", "class_changed");
  if (previous.owner !== next.owner) push("breaking", "owner_changed");
  if (previous.optional && !next.optional) push("breaking", "optional_made_required");
  if (retentionSeconds(next) > retentionSeconds(previous)) push("breaking", "retention_lengthened");
  if (next.revision > previous.revision) push("breaking", "revision_raised");

  for (const recipient of added(previous.recipients, next.recipients)) {
    push(widening, "recipient_added", recipient);
  }
  for (const [item, operations] of Object.entries(next.data)) {
    const before = previous.data[item];
    if (before === undefined) {
      push(widening, "data_item_added", item);
    } else {
      for (const operation of added(before, operations)) {
        push(widening, "operation_added", `${item}:${operation}`);
      }
    }
  }
  for (const cookie of added(previous.cookies, next.cookies))
    push(widening, "cookie_added", cookie);
  // An item a store newly keeps for the purpose, unless the purpose already declared storing it.
  for (const item of storedAfter) {
    if (storedBefore.has(item) || previous.data[item]?.includes("store")) continue;
    push(widening, "stored_item_added", item);
  }

  if (previous.section?.hash !== next.section?.hash) push("editorial", "section_text_changed");

  const narrowed =
    (!previous.optional && next.optional) ||
    retentionSeconds(next) < retentionSeconds(previous) ||
    added(next.recipients, previous.recipients).length > 0 ||
    added(next.cookies, previous.cookies).length > 0 ||
    Object.entries(previous.data).some(
      ([item, operations]) => added(next.data[item] ?? [], operations).length > 0,
    );
  if (narrowed) push("editorial", "declaration_narrowed");

  const detailChanged =
    !sameList(previous.routes, next.routes) ||
    previous.section?.path !== next.section?.path ||
    previous.section?.locale !== next.section?.locale ||
    !sameList(previous.section?.regions, next.section?.regions) ||
    (previous.retention !== next.retention &&
      retentionSeconds(previous) === retentionSeconds(next));
  if (detailChanged) push("editorial", "declaration_detail_changed");

  return reasons;
}

function revisionErrors(previous: Purpose, next: Purpose, reasons: TierReason[]): TierError[] {
  const errors: TierError[] = [];
  const purpose = next.id;
  const breakingChange = reasons.some(
    (reason) => reason.tier === "breaking" && reason.code !== "revision_raised",
  );
  if (next.revision < previous.revision) {
    errors.push({
      code: "revision_decreased",
      purpose,
      message: `Revision of ${purpose} went from ${previous.revision} to ${next.revision}; a revision never decreases`,
    });
  }
  if (breakingChange && next.revision <= previous.revision) {
    errors.push({
      code: "breaking_without_revision",
      purpose,
      message: `${purpose} has a breaking change; its revision must be raised above ${previous.revision}`,
    });
  }
  if (!breakingChange && next.revision > previous.revision) {
    errors.push({
      code: "revision_raised_without_breaking_change",
      purpose,
      message: `Revision of ${purpose} was raised without a breaking change; a revision is raised only by a breaking change`,
    });
  }
  return errors;
}

/**
 * Compares a new manifest with the last published one and computes the minimum tier of the change
 * (protocol §4). Pass `null` when nothing was published before; every purpose is then new.
 *
 * Both manifests are expected to be valid (`validateManifest`). The result lists, per purpose, the
 * detected changes and the tier each demands; `errors` for violations of the revision rules ("A
 * breaking change must raise the revision"; glossary: a revision is "raised only by a breaking
 * change"); and the lowering processors to review ("A new lowering processor is always flagged
 * for review").
 *
 * Two things the table does not spell out are treated as the widening they are:
 * - A store item that newly names a purpose counts like a new data item on that purpose
 *   (`stored_item_added`): additive, or breaking on a `consent` purpose.
 * - A purpose that was published before, removed and is declared again (`options.history`) is a
 *   breaking change (`purpose_readded`) and must start above the highest revision it ever had
 *   (`revision_not_above_history`). Otherwise removing and re-adding a purpose would revive old
 *   grants for a new scope.
 */
export function computeMinimumTier(
  previous: Manifest | null,
  next: Manifest,
  options: TierOptions = {},
): TierResult {
  const reasons: TierReason[] = [];
  const purposes: PurposeTier[] = [];
  const errors: TierError[] = [];

  if (previous && previous.app !== next.app) {
    errors.push({
      code: "app_mismatch",
      message: `Manifests belong to different apps: ${previous.app} and ${next.app}`,
    });
  }

  const before = new Map((previous?.purposes ?? []).map((purpose) => [purpose.id, purpose]));
  const after = new Set(next.purposes.map((purpose) => purpose.id));
  const storedBefore = storedItems(previous);
  const storedAfter = storedItems(next);
  const none: ReadonlySet<string> = new Set();
  const history = options.history ?? {};

  for (const purpose of next.purposes) {
    const old = before.get(purpose.id);
    const highest = Object.hasOwn(history, purpose.id) ? history[purpose.id] : undefined;
    let purposeReasons: TierReason[];
    if (old) {
      purposeReasons = diffPurpose(
        old,
        purpose,
        storedBefore.get(purpose.id) ?? none,
        storedAfter.get(purpose.id) ?? none,
      );
      errors.push(...revisionErrors(old, purpose, purposeReasons));
    } else if (highest === undefined) {
      purposeReasons = [{ tier: "additive", code: "purpose_added", purpose: purpose.id }];
    } else {
      purposeReasons = [{ tier: "breaking", code: "purpose_readded", purpose: purpose.id }];
      if (purpose.revision <= highest) {
        errors.push({
          code: "revision_not_above_history",
          purpose: purpose.id,
          message: `${purpose.id} was published before at revision ${highest}; declared again, its revision must be above ${highest}`,
        });
      }
    }
    if (purposeReasons.length > 0) {
      purposes.push({
        purpose: purpose.id,
        tier: maxTier(purposeReasons.map((reason) => reason.tier)),
        reasons: purposeReasons,
      });
      reasons.push(...purposeReasons);
    }
  }
  for (const id of before.keys()) {
    if (!after.has(id)) {
      const reason: TierReason = { tier: "editorial", code: "purpose_removed", purpose: id };
      purposes.push({ purpose: id, tier: "editorial", reasons: [reason] });
      reasons.push(reason);
    }
  }

  const featuresBefore = new Map(
    (previous?.features ?? []).map((feature) => [feature.id, feature]),
  );
  const featuresAfter = new Set((next.features ?? []).map((feature) => feature.id));
  for (const feature of next.features ?? []) {
    const old = featuresBefore.get(feature.id);
    if (!old) {
      reasons.push({ tier: "additive", code: "feature_added", feature: feature.id });
    } else if (added(old.purposes, feature.purposes).length > 0) {
      reasons.push({ tier: "additive", code: "feature_extended", feature: feature.id });
    }
  }
  for (const id of featuresBefore.keys()) {
    if (!featuresAfter.has(id))
      reasons.push({ tier: "editorial", code: "feature_removed", feature: id });
  }

  const loweringBefore = new Map(
    (previous?.lowering ?? []).map((entry) => [entry.processor, entry.to]),
  );
  const loweringProcessors = next.lowering
    .filter((entry) => loweringBefore.get(entry.processor) !== entry.to)
    .map((entry) => entry.processor);

  return {
    tier: maxTier(reasons.map((reason) => reason.tier)),
    purposes,
    reasons,
    errors,
    review: { loweringProcessors },
  };
}
