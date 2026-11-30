/**
 * Which badge colour a value gets. Colour only repeats what the badge's text says.
 */

/** The tone classes of a badge. */
export type Tone = "ok" | "warn" | "danger" | "info" | "";

/** A tier: breaking changes stand out, additive ones are marked, editorial ones are plain. */
export function tierTone(tier: string): Tone {
  if (tier === "breaking") return "danger";
  return tier === "additive" ? "warn" : "";
}

/** A policy version's state: in force, approved and waiting, awaiting a decision, or closed. */
export function stateTone(state: string): Tone {
  if (state === "in_force") return "ok";
  if (state === "approved") return "info";
  if (state === "pending") return "warn";
  return state === "rejected" ? "danger" : "";
}

/** A request's status; an overdue request is always marked as such. */
export function requestTone(status: string, overdue: boolean): Tone {
  if (status === "completed") return "ok";
  if (overdue || status === "failed") return "danger";
  return status === "in_progress" ? "info" : "warn";
}

/** A finding's decision: nothing declares an unknown one; a blocked one is declared but not allowed. */
export function decisionTone(decision: string): Tone {
  return decision === "unknown" ? "danger" : "warn";
}

/** The review status of a regional rule. */
export function reviewTone(status: string): Tone {
  return status === "reviewed" ? "ok" : "warn";
}
