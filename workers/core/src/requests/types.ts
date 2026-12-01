/**
 * A data-subject request as the admin and user APIs report it, as plain data.
 */
import type { RequestStatusResponse } from "@consentedge/schema";
import type { RequestRecord } from "../store/types.ts";

/** A request as the APIs report it: the stored record, and whether its deadline has passed. */
export interface RequestView extends RequestRecord {
  overdue: boolean;
  /**
   * The deletion tasks of an erasure request (protocol §7): how many core holds and how many of
   * them are open. The request completes only when none is open.
   */
  tasks: { total: number; open: number };
  /** For a completed export, the link the app offers. Passed through, never stored. */
  download?: RequestStatusResponse["download"];
}
