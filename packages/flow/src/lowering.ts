/**
 * Lowering: the weaker label a lowering processor's output carries (glossary: Lowering
 * processor).
 *
 * The manifest's `to` is an uninterpreted name. This prototype gives meaning to two:
 *
 * - `public`: no subjects, class and owner `public`;
 * - anything else (`aggregate` in the specification's example): the subjects become a cohort
 *   named after the processor, and class `personal` becomes `confidential`.
 *
 * Permitted purposes, categories, sources and lineage are kept: lowering weakens who the value
 * is about, not what it may be used for.
 */
import { isCohort, type Label } from "./label.ts";

/** The lowered form of `label` for the output of processor `processor`. */
export function lower(label: Label, processor: string, to: string): Label {
  if (to === "public") {
    return Object.freeze({ ...label, class: "public", owner: "public", subjects: [] });
  }
  const size = isCohort(label.subjects) ? label.subjects.size : label.subjects.length;
  return Object.freeze({
    ...label,
    class: label.class === "personal" ? "confidential" : label.class,
    subjects: { cohort: processor, size },
  });
}
