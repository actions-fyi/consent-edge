/**
 * Event intake (protocol §9, §11: `POST /v1/events`). Takes the events that need no proof:
 * withdrawals and request events. Idempotent by event ID.
 */
import {
  eventId,
  EventsBatchRequestSchema,
  hasRequiredAuthority,
  isRequestEvent,
  recordRefusal,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type {
  DataOwner,
  EventRecord,
  EventRejectionReason,
  EventResult,
  EventsBatchResponse,
  StoredEvent,
} from "@consentedge/schema";
import * as v from "valibot";
import { HttpProblem } from "../http/problem.ts";
import { inputIssues } from "../http/validate.ts";
import type { EventStore, PolicyStore } from "../store/index.ts";

export type { EventRejectionReason } from "@consentedge/schema";

/** What intake needs to know about the moment, the deployment and the caller. */
export interface IntakeOptions {
  /** Now, in milliseconds since the epoch. */
  now: number;
  /** How far ahead of now an event may be dated, in milliseconds. */
  skewWindowMs: number;
  /** Who sends the batch: the app's server records origin `app`, the middleware origin `gate`. */
  caller: "app" | "gate";
}

/** The longest a request's deadline may lie after the request (protocol §11): 31 days. */
export const MAX_REQUEST_DEADLINE_MS = 31 * 86_400_000;

/**
 * Parses the body of `POST /v1/events`. A body that is not a batch answers `invalid_request`; a
 * malformed event refuses the whole batch with `invalid_event`. The issues name paths, never
 * values.
 */
export function parseBatch(body: unknown): EventRecord[] {
  const result = v.safeParse(EventsBatchRequestSchema, body);
  if (result.success) return result.output.events;
  const issues = inputIssues(result.issues);
  const inEvent = issues.some((issue) => /^events\.\d+/.test(issue.path));
  throw new HttpProblem(inEvent ? "invalid_event" : "invalid_request", {
    detail: inEvent
      ? "The batch contains a malformed event."
      : "The body is not a batch of events.",
    extensions: { issues },
  });
}

/** What intake knows of a declaration of the app. */
export type KnownDeclaration = { id: string; optional: boolean; owner: DataOwner };

/**
 * The declarations of the app that an event may name: those of the version in force, and, for an
 * ID that version no longer has, the newest version that had it. A party can therefore still
 * withdraw from, or have erased, a declaration the policy has dropped.
 */
export async function knownDeclarations(
  store: PolicyStore,
  app: string,
): Promise<KnownDeclaration[]> {
  const versions = await store.listPolicies(app);
  const known = new Map<string, KnownDeclaration>();
  const inForce = versions.find((row) => row.version.state === "in_force");
  for (const row of [...(inForce ? [inForce] : []), ...versions]) {
    for (const declaration of row.version.declarations) {
      if (!known.has(declaration.id)) known.set(declaration.id, declaration);
    }
  }
  return [...known.values()];
}

/**
 * Checks well-formed events against what the caller may record, and says which are refused and
 * why (protocol §11). In order:
 *
 * 1. `foreign_app`: the event's app is not the caller's.
 * 2. `proof_required`: a `consent` goes to `POST /v1/apps/{app}/consents`.
 * 3. `origin_not_allowed`: the origin is not the caller's (`app` for the app's server, `gate`
 *    for the middleware), or the event is a `merged`, which core records itself
 *    (`POST /v1/apps/{app}/merges`).
 * 4. `missing_authority`: the actor's authority does not cover the event type.
 * 5. `in_the_future`: `occurredAt` is ahead of now by more than the skew window.
 * 6. `unknown_declaration`: core knows no policy version of the app with a declaration that a
 *    `withdrawn` or a `request_erasure` names.
 * 7. `not_optional`, `wrong_party_kind`: a `withdrawn` names a declaration nobody chooses, or
 *    one the subject's kind cannot consent for.
 * 8. `deadline_too_late`: a request's deadline lies more than 31 days after the request.
 */
export async function screen(
  store: PolicyStore,
  app: string,
  events: readonly EventRecord[],
  options: IntakeOptions,
): Promise<(EventRejectionReason | null)[]> {
  const naming = events.some(
    (event) =>
      event.type === "withdrawn" ||
      (event.type === "request_erasure" && event.declaration !== undefined),
  );
  const declarations = naming ? await knownDeclarations(store, app) : [];
  const latest = options.now + options.skewWindowMs;
  return events.map((event) => {
    if (event.app !== app) return "foreign_app";
    if (event.type === "consent") return "proof_required";
    if (event.origin !== options.caller || event.type === "merged") return "origin_not_allowed";
    if (!hasRequiredAuthority(event)) return "missing_authority";
    if (timestampMs(event.occurredAt) > latest) return "in_the_future";
    if (event.type === "withdrawn") {
      const refusal = recordRefusal(event, declarations);
      if (refusal !== null) return refusal;
    }
    if (
      event.type === "request_erasure" &&
      event.declaration !== undefined &&
      !declarations.some((declaration) => declaration.id === event.declaration)
    ) {
      return "unknown_declaration";
    }
    if (
      isRequestEvent(event) &&
      "deadline" in event &&
      timestampMs(event.deadline) > timestampMs(event.occurredAt) + MAX_REQUEST_DEADLINE_MS
    ) {
      return "deadline_too_late";
    }
    return null;
  });
}

/**
 * Takes a batch: computes the IDs, screens the events, stores the accepted ones and answers one
 * result per event, in request order (protocol §11).
 */
export async function intake(
  store: EventStore & PolicyStore,
  app: string,
  events: readonly EventRecord[],
  options: IntakeOptions,
): Promise<EventsBatchResponse> {
  const ids = await Promise.all(events.map((event) => eventId(event)));
  const refusals = await screen(store, app, events, options);
  const accepted: StoredEvent[] = [];
  events.forEach((event, index) => {
    const id = ids[index];
    if (id !== undefined && refusals[index] === null) {
      accepted.push({ ...event, id } as StoredEvent);
    }
  });
  const outcomes =
    accepted.length === 0
      ? []
      : (await store.appendEvents(app, accepted, { receivedAt: toTimestamp(options.now) }))
          .outcomes;
  let next = 0;
  const results = events.map((_event, index): EventResult => {
    const id = ids[index] as EventResult["id"];
    const reason = refusals[index];
    if (reason) return { id, status: "rejected", reason };
    return { id, status: outcomes[next++] ?? "duplicate" };
  });
  return { results };
}
