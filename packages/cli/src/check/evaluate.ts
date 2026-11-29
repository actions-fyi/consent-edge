/**
 * The verdict of `consentedge check`: the minimum tier of a change against the declared tier, and
 * the revision rules (protocol §4). Pure.
 */
import {
  computeMinimumTier,
  tierAtLeast,
  type Hash,
  type Manifest,
  type Tier,
  type TierError,
  type TierResult,
} from "@consentedge/schema";
import type { Diagnostic } from "../diagnostics.ts";

/** Where the manifest a change is compared with came from. */
export interface BaseInfo {
  /** `none`: nothing was published before; every purpose is new. */
  source: "core" | "file" | "git" | "none";
  /** The file or git ref, for `file` and `git`; core's URL for `core`. */
  from?: string;
  /** Hash of the base manifest; `null` for `none`. */
  hash: Hash | null;
  /** For `core`: the base is approved and not in force yet; core compares with it all the same. */
  approved?: boolean;
}

/** Why a check failed. */
export interface CheckProblem {
  code: "tier_not_declared" | "tier_below_minimum" | TierError["code"];
  message: string;
  /** The purpose concerned, for revision rules. */
  purpose?: string;
}

/** The result of `consentedge check`, and the document `--json` prints. */
export interface CheckReport {
  /** True when the change may be merged as declared. */
  ok: boolean;
  app: string;
  /** Hash of the manifest compiled from the working tree. */
  manifest: Hash;
  base: BaseInfo;
  tier: { declared: Tier | null; minimum: Tier };
  /** What makes the check fail. Empty when `ok`. */
  problems: CheckProblem[];
  /** Every changed purpose with its own minimum tier and reasons. */
  purposes: TierResult["purposes"];
  /** All detected changes, including those about features. */
  reasons: TierResult["reasons"];
  /** Lowering processors that are new or changed their target: always flagged for review. */
  review: { loweringProcessors: string[] };
  /** Remarks that do not fail the check. */
  notes: string[];
  /** Warnings from compiling the declarations. */
  warnings: Diagnostic[];
}

/** Input of {@link evaluateCheck}. */
export interface CheckInput {
  manifest: Manifest;
  manifestHash: Hash;
  /** The last published manifest, or `null` when there is none. */
  base: Manifest | null;
  baseInfo: BaseInfo;
  /** The highest revision each purpose ever had, if known (see `computeMinimumTier`). */
  history?: Readonly<Record<string, number>> | undefined;
  /** The tier the author declared: `--tier`, else `tier` in `consentedge.yaml`. */
  declared: Tier | undefined;
  warnings?: readonly Diagnostic[];
}

/**
 * Compares the new manifest with the base and judges the declared tier. The check fails when no
 * tier is declared, when the declared tier is below the minimum, or when a revision rule is
 * violated ("A breaking change must raise the revision"). New lowering processors are reported
 * for review and do not fail it.
 */
export function evaluateCheck(input: CheckInput): CheckReport {
  const result = computeMinimumTier(input.base, input.manifest, { history: input.history });
  const problems: CheckProblem[] = [];
  const notes: string[] = [];

  if (input.declared === undefined) {
    problems.push({
      code: "tier_not_declared",
      message: `No tier is declared. This change needs at least "${result.tier}": set "tier" in privacy/consentedge.yaml or pass --tier`,
    });
  } else if (!tierAtLeast(input.declared, result.tier)) {
    problems.push({
      code: "tier_below_minimum",
      message: `The declared tier "${input.declared}" is below the minimum "${result.tier}"`,
    });
  } else if (input.declared !== result.tier) {
    notes.push(
      `The declared tier "${input.declared}" is above the minimum "${result.tier}". Core treats the change as declared`,
    );
  }
  for (const error of result.errors) {
    problems.push({
      code: error.code,
      message: error.message,
      ...(error.purpose === undefined ? {} : { purpose: error.purpose }),
    });
  }
  if (input.baseInfo.approved) {
    notes.push(
      "The base is a change that is approved and not in force yet: core compares the next submission with it",
    );
  }
  if (input.baseInfo.source === "none") {
    notes.push("Nothing is published yet: every purpose counts as new");
  }

  return {
    ok: problems.length === 0,
    app: input.manifest.app,
    manifest: input.manifestHash,
    base: input.baseInfo,
    tier: { declared: input.declared ?? null, minimum: result.tier },
    problems,
    purposes: result.purposes,
    reasons: result.reasons,
    review: result.review,
    notes,
    warnings: [...(input.warnings ?? [])],
  };
}
