/**
 * Labels and the join rule (glossary: Label).
 *
 * A label is plain, frozen, JSON-serialisable data. It names identifiers only: subjects, data
 * items, purposes, stores and processors. It never holds a value.
 */
import type { DataClass, DataOwner, PurposeId, SubjectId } from "@consentedge/schema";

/** Many subjects, collapsed: the label no longer names them one by one. */
export type Cohort = {
  /**
   * What the cohort is drawn from: the sources of the collapsed values, joined with `+`; or the
   * ID of the lowering processor that made it.
   */
  readonly cohort: string;
  /** An upper bound of how many subjects it covers. */
  readonly size: number;
};

/** Metadata that travels with a value. */
export interface Label {
  /** The data class. Joins take the stricter one. */
  readonly class: DataClass;
  /** Who the data belongs to. Joins take the stricter one. */
  readonly owner: DataOwner;
  /** The subjects the value is about, sorted; or a cohort once there are too many. */
  readonly subjects: readonly SubjectId[] | Cohort;
  /** Data items the value carries, e.g. `contact.email`, sorted. */
  readonly categories: readonly string[];
  /** Purposes the value may be used for, sorted. Joins intersect them. */
  readonly purposes: readonly PurposeId[];
  /** Store or source IDs the value came from, sorted. */
  readonly sources: readonly string[];
  /** IDs of the processors the value went through, in order. */
  readonly lineage: readonly string[];
}

/** How many subjects a label names one by one before it collapses into a cohort. */
export const DEFAULT_COHORT_THRESHOLD = 100;

const CLASS_RANK: Record<DataClass, number> = { public: 0, confidential: 1, personal: 2 };
const OWNER_RANK: Record<DataOwner, number> = { public: 0, organisation: 1, person: 2 };

/** True if the label's subjects are a cohort. */
export function isCohort(subjects: Label["subjects"]): subjects is Cohort {
  return !Array.isArray(subjects);
}

/** The stricter of two data classes: `personal` over `confidential` over `public`. */
export function stricterClass(a: DataClass, b: DataClass): DataClass {
  return CLASS_RANK[a] >= CLASS_RANK[b] ? a : b;
}

/** The stricter of two owners: `person` over `organisation` over `public`. */
export function stricterOwner(a: DataOwner, b: DataOwner): DataOwner {
  return OWNER_RANK[a] >= OWNER_RANK[b] ? a : b;
}

function sortedUnion(lists: readonly (readonly string[])[]): readonly string[] {
  const [first, ...rest] = lists;
  if (first === undefined) return [];
  const set = new Set(first);
  const before = set.size;
  for (const list of rest) {
    if (list !== first) for (const value of list) set.add(value);
  }
  // Inputs are sorted and distinct already, so an unchanged size means the first list is the union.
  return set.size === before && before === first.length ? first : [...set].toSorted();
}

function intersection(lists: readonly (readonly string[])[]): readonly string[] {
  const [first, ...rest] = lists;
  if (first === undefined) return [];
  const kept = first.filter((value) =>
    rest.every((list) => list === first || list.includes(value)),
  );
  return kept.length === first.length ? first : kept;
}

function joinSubjects(
  labels: readonly Label[],
  sources: readonly string[],
  threshold: number,
): Label["subjects"] {
  const listed: (readonly string[])[] = [];
  let cohorts = 0;
  for (const { subjects } of labels) {
    if (isCohort(subjects)) cohorts += subjects.size;
    else listed.push(subjects);
  }
  const subjects = sortedUnion(listed);
  // Members of a cohort are not known, so they cannot be deduplicated: the size is a bound.
  if (cohorts > 0 || subjects.length > threshold) {
    return { cohort: sources.join("+"), size: cohorts + subjects.length };
  }
  return subjects;
}

/**
 * Joins labels: union of subjects, categories and sources; intersection of permitted purposes;
 * the stricter class and owner; lineage in order of first appearance. More than `threshold`
 * subjects collapse into a cohort named after the joined sources, and a cohort never expands
 * again. At least one label is required: a value that came from nowhere has no label.
 */
export function join(
  labels: readonly Label[],
  threshold: number = DEFAULT_COHORT_THRESHOLD,
): Label {
  const [first] = labels;
  if (first === undefined) throw new TypeError("join needs at least one label");
  let dataClass = first.class;
  let owner = first.owner;
  for (const label of labels) {
    dataClass = stricterClass(dataClass, label.class);
    owner = stricterOwner(owner, label.owner);
  }
  const sources = sortedUnion(labels.map((label) => label.sources));
  return Object.freeze({
    class: dataClass,
    owner,
    subjects: joinSubjects(labels, sources, threshold),
    categories: sortedUnion(labels.map((label) => label.categories)),
    purposes: intersection(labels.map((label) => label.purposes)),
    sources,
    lineage: [...new Set(labels.flatMap((label) => label.lineage))],
  });
}

/**
 * The label of a processor's output: the joined input label with the processor's ID appended to
 * its lineage and, if the processor declares what its output is, that data item among the
 * categories.
 */
export function withLineage(label: Label, processor: string, output?: string): Label {
  return Object.freeze({
    ...label,
    categories:
      output === undefined || label.categories.includes(output)
        ? label.categories
        : [...label.categories, output].toSorted(),
    lineage: [...label.lineage, processor],
  });
}

/** The label with another source added: the place the value rested in or passed through. */
export function withSource(label: Label, source: string): Label {
  if (label.sources.includes(source)) return label;
  return Object.freeze({ ...label, sources: [...label.sources, source].toSorted() });
}

/** The subjects a label names one by one. Empty for a cohort. */
export function listedSubjects(label: Label): readonly SubjectId[] {
  return isCohort(label.subjects) ? [] : label.subjects;
}
