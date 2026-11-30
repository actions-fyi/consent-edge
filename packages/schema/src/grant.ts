/**
 * Grant state: a deterministic function of the set of events (protocol §7, "State").
 */
import * as v from "valibot";
import type { Hash } from "./hash.ts";
import type { PurposeId, SubjectId } from "./identifiers.ts";
import type { StoredEvent } from "./events.ts";
import type { Timestamp } from "./time.ts";

/**
 * Default skew window: none, so the latest record decides and a withdrawal wins only at the same
 * instant (protocol §7; a deployment may set a longer window).
 */
export const DEFAULT_SKEW_WINDOW_MS = 0;

/**
 * The states of a grant.
 *
 * - `granted`: the deciding event is `granted` at the purpose's current revision.
 * - `outdated`: the deciding event is `granted`, but for another revision. It does not count.
 * - `withdrawn`: the deciding event is `withdrawn`.
 * - `none`: there is no `granted` or `withdrawn` event. Not a refusal.
 */
export const GRANT_STATES = ["granted", "outdated", "withdrawn", "none"] as const;
/** One of {@link GRANT_STATES}. */
export type GrantState = (typeof GRANT_STATES)[number];

/** Valibot schema for {@link GrantState}. */
export const GrantStateSchema = v.picklist(GRANT_STATES);

/** The current state of one party for one declaration (glossary: Grant). */
export interface Grant {
  state: GrantState;
  /** The revision the deciding event names. Absent when `state` is `none`. */
  revision?: number;
  /** The ID of the deciding event. Absent when `state` is `none`. */
  event?: Hash;
  /** When the deciding event occurred. Absent when `state` is `none`. */
  occurredAt?: Timestamp;
}

/** Options of {@link computeGrant}. */
export interface ComputeGrantOptions {
  /** The declaration's current revision in the policy version in force. */
  currentRevision: number;
  /** Skew window in milliseconds. Defaults to {@link DEFAULT_SKEW_WINDOW_MS}. */
  skewWindowMs?: number;
  /** If given, events of other subjects are ignored. */
  subject?: SubjectId;
  /** If given, events of other purposes are ignored. */
  purpose?: PurposeId;
}

type GrantEventLike = Extract<StoredEvent, { type: "granted" | "withdrawn" }>;

function isGrantEventLike(event: StoredEvent): event is GrantEventLike {
  return event.type === "granted" || event.type === "withdrawn";
}

/**
 * Computes the grant for one subject and one purpose from a set of events (protocol §7, State).
 *
 * 1. Take the `granted` and `withdrawn` events (of `options.subject` and
 *    `options.purpose`, if given; otherwise the caller passes the events of one pair). Events with
 *    the same `id` count once.
 * 2. Order by `occurredAt`, then by `id`.
 * 3. A `granted` event is set aside if a `withdrawn` event precedes it in that order by at most
 *    the skew window (`granted.occurredAt − withdrawn.occurredAt ≤ skewWindowMs`): the withdrawal
 *    wins. The last event not set aside decides.
 * 4. If the deciding event is `granted` and its `revision` is not `currentRevision`, the state is
 *    `outdated`, which does not count as granted.
 *
 * The result depends only on the set of events, not on their order in the input.
 */
export function computeGrant(events: Iterable<StoredEvent>, options: ComputeGrantOptions): Grant {
  const skewWindowMs = options.skewWindowMs ?? DEFAULT_SKEW_WINDOW_MS;
  const byId = new Map<string, GrantEventLike & { ms: number }>();
  for (const event of events) {
    if (!isGrantEventLike(event)) continue;
    if (options.subject !== undefined && event.subject !== options.subject) continue;
    if (options.purpose !== undefined && event.purpose !== options.purpose) continue;
    byId.set(event.id, { ...event, ms: Date.parse(event.occurredAt) });
  }
  const ordered = [...byId.values()].toSorted(
    (a, b) => a.ms - b.ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  let decider: (typeof ordered)[number] | undefined;
  let lastRefusalMs = -Infinity;
  for (const event of ordered) {
    if (event.type === "granted") {
      if (event.ms - lastRefusalMs <= skewWindowMs) continue;
    } else {
      lastRefusalMs = event.ms;
    }
    decider = event;
  }

  if (!decider) return { state: "none" };
  const state: GrantState =
    decider.type === "withdrawn"
      ? "withdrawn"
      : decider.revision === options.currentRevision
        ? "granted"
        : "outdated";
  return { state, revision: decider.revision, event: decider.id, occurredAt: decider.occurredAt };
}

/** One entry of the result of {@link computeGrants}. */
export interface SubjectPurposeGrant {
  subject: SubjectId;
  purpose: PurposeId;
  grant: Grant;
}

/**
 * Computes the grants of every subject and purpose pair that occurs in the events (protocol §7).
 * `revisions` maps each purpose to its current revision; pairs whose purpose is not in it are left
 * out. The result is sorted by subject, then purpose.
 */
export function computeGrants(
  events: Iterable<StoredEvent>,
  options: { revisions: Readonly<Record<PurposeId, number>>; skewWindowMs?: number },
): SubjectPurposeGrant[] {
  const groups = new Map<string, { subject: string; purpose: string; events: StoredEvent[] }>();
  for (const event of events) {
    if (!isGrantEventLike(event)) continue;
    const key = `${event.subject}\n${event.purpose}`;
    let group = groups.get(key);
    if (!group) {
      group = { subject: event.subject, purpose: event.purpose, events: [] };
      groups.set(key, group);
    }
    group.events.push(event);
  }
  const result: SubjectPurposeGrant[] = [];
  for (const key of [...groups.keys()].toSorted()) {
    const group = groups.get(key);
    if (!group) continue;
    const currentRevision = options.revisions[group.purpose];
    if (currentRevision === undefined) continue;
    result.push({
      subject: group.subject,
      purpose: group.purpose,
      grant: computeGrant(group.events, {
        currentRevision,
        ...(options.skewWindowMs === undefined ? {} : { skewWindowMs: options.skewWindowMs }),
      }),
    });
  }
  return result;
}
