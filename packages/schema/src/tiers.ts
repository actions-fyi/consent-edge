/**
 * Tiers: the weight of a change (protocol §5).
 */
import { TIERS, type Tier } from "./enums.ts";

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

/** True when a tier is not below a minimum. */
export function tierAtLeast(tier: Tier, minimum: Tier): boolean {
  return compareTiers(tier, minimum) >= 0;
}
