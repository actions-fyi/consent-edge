/**
 * Lineage records: what a processor run used, for whom, and whom it skipped.
 *
 * The label carries lineage with the value (sources, subjects, processor IDs). These records are
 * the same facts at rest: an app stores them and answers "which outputs came from this subject"
 * when a subject withdraws or asks for erasure.
 */
import type { PurposeId, SubjectId } from "@consentedge/schema";
import type { Label } from "./label.ts";

/** One processor run, as recorded. Identifiers only: no values, no free text. */
export interface LineageRecord {
  /** The processor's ID. */
  readonly processor: string;
  /** The purpose the processor ran for. */
  readonly purpose: PurposeId;
  /** False if the whole run was skipped because a subject was not entitled. */
  readonly ran: boolean;
  /** Subjects of the output (those that were entitled), or the cohort. */
  readonly subjects: Label["subjects"];
  /** Subjects left out because they were not entitled to the purpose. */
  readonly skipped: readonly SubjectId[];
  /** Stores and sources the inputs came from. */
  readonly sources: readonly string[];
  /** The lowering target, if the processor lowered its output's label. */
  readonly lowered?: string;
}

/** Receives every {@link LineageRecord}. Must not throw. */
export type LineageRecorder = (record: LineageRecord) => void;

/** A recorder that keeps records in memory, for tests and for flushing at the end of a request. */
export function memoryLineage(): { readonly records: LineageRecord[]; record: LineageRecorder } {
  const records: LineageRecord[] = [];
  return { records, record: (entry) => void records.push(entry) };
}
