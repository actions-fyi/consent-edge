/**
 * Grant state: a deterministic function of the set of events (protocol §7, "State").
 */
import * as v from "valibot";
import type { Hash } from "./hash.ts";
import type { DeclarationId, SubjectId } from "./identifiers.ts";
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
 * - `granted`: the deciding record allows the declaration at its current revision, and the
 *   consent has not expired.
 * - `outdated`: the deciding record allows it, but for another revision. It does not count.
 * - `expired`: the deciding record allows it, but the consent's validity has run out.
 * - `declined`: the deciding record is a consent that offered the declaration and did not allow
 *   it. Not an explicit withdrawal.
 * - `withdrawn`: the deciding record is a withdrawal.
 * - `none`: no record names the declaration. Not a refusal.
 */
export const GRANT_STATES = [
  "granted",
  "outdated",
  "expired",
  "declined",
  "withdrawn",
  "none",
] as const;
/** One of {@link GRANT_STATES}. */
export type GrantState = (typeof GRANT_STATES)[number];

/** Valibot schema for {@link GrantState}. */
export const GrantStateSchema = v.picklist(GRANT_STATES);

/** The current state of one party for one declaration (glossary: Grant). */
export interface Grant {
  state: GrantState;
  /** The revision the deciding record names for the declaration. Only where it allows it. */
  revision?: number;
  /** The ID of the deciding record. Absent when `state` is `none`. */
  event?: Hash;
  /** When the deciding record occurred. Absent when `state` is `none`. */
  occurredAt?: Timestamp;
  /**
   * When the consent was given, where the deciding record allows the declaration: the record's
   * own time, or for a carried grant the time of the visitor's consent. The validity counts from
   * here.
   */
  since?: Timestamp;
  /** True when the consent was given while the Global Privacy Control signal was set. */
  gpc?: boolean;
  /**
   * True when the state is `granted` and the party is to be asked again now: the consent is
   * within the ask-again lead of its expiry. It still counts until it expires.
   */
  askAgain?: true;
}

/** When a consent stops counting, and from when the party is asked again. */
export interface GrantExpiry {
  /** The current time. */
  now: Date | number;
  /** How long a consent lasts, in milliseconds: the hard expiry. */
  validityMs: number;
  /**
   * How long before the expiry the party is asked again, in milliseconds. Absent or 0: it is
   * asked again only once the consent has expired.
   */
  askAgainLeadMs?: number | undefined;
}

/** Options of {@link computeGrant}. */
export interface ComputeGrantOptions {
  /** The declaration the grant is for. */
  declaration: DeclarationId;
  /** The declaration's current revision in the policy version in force. */
  currentRevision: number;
  /** Skew window in milliseconds. Defaults to {@link DEFAULT_SKEW_WINDOW_MS}. */
  skewWindowMs?: number;
  /** If given, events of other subjects are ignored. */
  subject?: SubjectId;
  /** If given, a consent older than the validity reads `expired`. */
  expiry?: GrantExpiry | undefined;
}

interface Act {
  id: Hash;
  ms: number;
  occurredAt: Timestamp;
  kind: "allow" | "decline" | "withdraw";
  revision?: number;
  since?: Timestamp;
  gpc?: boolean;
}

/** What an event says about one declaration; `undefined` when it does not name it. */
function actOf(event: StoredEvent, declaration: DeclarationId): Act | undefined {
  const base = { id: event.id, ms: Date.parse(event.occurredAt), occurredAt: event.occurredAt };
  if (event.type === "consent") {
    const offered = Object.hasOwn(event.offered, declaration)
      ? event.offered[declaration]
      : undefined;
    if (!offered) return undefined;
    if (!event.granted.includes(declaration)) return { ...base, kind: "decline" };
    return {
      ...base,
      kind: "allow",
      revision: offered.revision,
      since: event.occurredAt,
      ...(event.context?.gpc === true ? { gpc: true } : {}),
    };
  }
  if (event.type === "withdrawn") {
    return event.declarations.includes(declaration) ? { ...base, kind: "withdraw" } : undefined;
  }
  if (event.type === "merged") {
    const carried = Object.hasOwn(event.carried, declaration)
      ? event.carried[declaration]
      : undefined;
    if (carried) {
      return { ...base, kind: "allow", revision: carried.revision, since: carried.givenAt };
    }
    return event.answered?.declined.includes(declaration)
      ? { ...base, kind: "decline" }
      : undefined;
  }
  return undefined;
}

/** A place in the order of a party's records: the time in milliseconds, then the ID. */
export interface RecordPosition {
  ms: number;
  id: string;
}

/**
 * Where a party's records begin to count (protocol §7, "Erasure"): the position of its latest
 * completed erasure of everything, or `undefined` when it has none. An erasure of everything is
 * a `request_erasure` without `declaration`; it is completed by a `request_completed` of the same
 * subject that names the same `request`. Whoever recorded the two (the app, the middleware,
 * core) does not matter. Records at or before that position no longer count for the state: the
 * party is as if it had never answered.
 *
 * `events` are the events of one party, or of several with `subject` given.
 */
export function erasurePosition(
  events: Iterable<StoredEvent>,
  subject?: string,
): RecordPosition | undefined {
  const erasures = new Set<string>();
  const completions: Extract<StoredEvent, { type: "request_completed" }>[] = [];
  for (const event of events) {
    if (subject !== undefined && event.subject !== subject) continue;
    if (event.type === "request_erasure" && event.declaration === undefined) {
      erasures.add(`${event.subject}\n${event.request}`);
    } else if (event.type === "request_completed") {
      completions.push(event);
    }
  }
  let latest: RecordPosition | undefined;
  for (const event of completions) {
    if (!erasures.has(`${event.subject}\n${event.request}`)) continue;
    const position = { ms: Date.parse(event.occurredAt), id: event.id };
    if (!latest || comparePositions(position, latest) > 0) latest = position;
  }
  return latest;
}

/** Orders two positions: by time, then by ID. */
export function comparePositions(a: RecordPosition, b: RecordPosition): number {
  return a.ms - b.ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Computes the grant of one party for one declaration from a set of events (protocol §7, State).
 *
 * 0. Records at or before the party's latest completed erasure of everything do not count
 *    ({@link erasurePosition}).
 * 1. Take the records that name the declaration (of `options.subject`, if given; otherwise the
 *    caller passes the events of one party): a `consent` that offered it allows it if it is in
 *    `granted` and declines it otherwise; a `withdrawn` that lists it withdraws it; a `merged`
 *    that carries it allows it, and one whose `answered.declined` lists it declines it. Events
 *    with the same `id` count once.
 * 2. Order by `occurredAt`, then by `id`.
 * 3. An allowing record is set aside if a withdrawal precedes it in that order by at most the
 *    skew window: the withdrawal wins. The last record not set aside decides.
 * 4. If the deciding record allows the declaration: the state is `outdated` when its revision is
 *    not `currentRevision`; otherwise `expired` when `options.expiry` is given and the consent
 *    was given (`since`) at least `validityMs` before `now`; otherwise `granted`. A `granted`
 *    state carries `askAgain` from `validityMs` minus `askAgainLeadMs` after `since` on
 *    ({@link isAskAgainDue}).
 *
 * The result depends only on the set of events, not on their order in the input.
 */
export function computeGrant(events: Iterable<StoredEvent>, options: ComputeGrantOptions): Grant {
  const skewWindowMs = options.skewWindowMs ?? DEFAULT_SKEW_WINDOW_MS;
  const all = [...events];
  const erased = erasurePosition(all, options.subject);
  const byId = new Map<string, Act>();
  for (const event of all) {
    if (options.subject !== undefined && event.subject !== options.subject) continue;
    const act = actOf(event, options.declaration);
    if (act && !(erased && comparePositions(act, erased) <= 0)) byId.set(event.id, act);
  }
  const ordered = [...byId.values()].toSorted(comparePositions);

  let decider: Act | undefined;
  let lastWithdrawalMs = -Infinity;
  for (const act of ordered) {
    if (act.kind === "allow") {
      if (act.ms - lastWithdrawalMs <= skewWindowMs) continue;
    } else if (act.kind === "withdraw") {
      lastWithdrawalMs = act.ms;
    }
    decider = act;
  }

  if (!decider) return { state: "none" };
  const reference = { event: decider.id, occurredAt: decider.occurredAt };
  if (decider.kind === "withdraw") return { state: "withdrawn", ...reference };
  if (decider.kind === "decline") return { state: "declined", ...reference };
  let state: GrantState = "granted";
  const since = decider.since ?? decider.occurredAt;
  if (decider.revision !== options.currentRevision) state = "outdated";
  else if (options.expiry && isExpired(since, options.expiry)) state = "expired";
  const askAgain =
    state === "granted" && options.expiry !== undefined && isAskAgainDue(since, options.expiry);
  return {
    state,
    ...(askAgain ? { askAgain: true as const } : {}),
    ...(decider.revision === undefined ? {} : { revision: decider.revision }),
    ...reference,
    ...(decider.since === undefined ? {} : { since: decider.since }),
    ...(decider.gpc === true ? { gpc: true } : {}),
  };
}

/**
 * True when a consent given at `since` no longer counts at `expiry.now`: at least `validityMs`
 * have passed (protocol §7, "Validity").
 */
export function isExpired(since: Timestamp, expiry: GrantExpiry): boolean {
  return new Date(expiry.now).getTime() - Date.parse(since) >= expiry.validityMs;
}

/**
 * True when a party with a consent given at `since` is to be asked again at `expiry.now` although
 * the consent still counts (protocol §7, "Validity"): at least `validityMs` minus
 * `askAgainLeadMs` have passed, and the consent has not expired. A lead as long as the validity
 * or longer asks from the start.
 */
export function isAskAgainDue(since: Timestamp, expiry: GrantExpiry): boolean {
  const lead = expiry.askAgainLeadMs ?? 0;
  if (lead <= 0 || isExpired(since, expiry)) return false;
  return new Date(expiry.now).getTime() - Date.parse(since) >= expiry.validityMs - lead;
}
