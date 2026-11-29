/**
 * Event intake (protocol §6, §7: "`POST /v1/events`: submit a batch. Idempotent by event ID").
 */
import {
  eventId,
  EventsBatchRequestSchema,
  hasRequiredAuthority,
  isDocumentEvent,
  isRequestEvent,
  parsePurpose,
  recordRefusal,
  subjectApp,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type {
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

/** What intake needs to know about the moment and the deployment. */
export interface IntakeOptions {
  /** Now, in milliseconds since the epoch. */
  now: number;
  /** Skew window (protocol §6), in milliseconds. */
  skewWindowMs: number;
}

/**
 * The longest a request's deadline may lie after the request: one calendar month is at most 31
 * days (legal rule R1; protocol §10: "a deadline one month ahead").
 */
export const MAX_REQUEST_DEADLINE_MS = 31 * 86_400_000;

function purposeOf(event: EventRecord): string | undefined {
  return "purpose" in event ? event.purpose : undefined;
}

/** True when a subject or purpose ID is scoped to another app. Device subjects have no app. */
function foreign(app: string, event: EventRecord): boolean {
  const subject = subjectApp(event.subject);
  if (subject !== undefined && subject !== app) return true;
  if (event.actor !== undefined && subjectApp(event.actor) !== app) return true;
  const purpose = purposeOf(event);
  const parsed = purpose === undefined ? undefined : parsePurpose(purpose);
  return parsed !== undefined && !parsed.catalogue && parsed.app !== app;
}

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

/**
 * Checks well-formed events against what the calling app may record, and says which are refused
 * and why. In order:
 *
 * 1. `foreign_app`: the subject, actor or purpose belongs to another app.
 * 2. `origin_not_allowed`: an app server records events of origin `app` only.
 * 3. `missing_authority`: the actor's authority does not cover the event type.
 * 4. `not_the_data_subject`: `granted` for a person by anybody else (legal rule C9).
 * 5. `not_acceptable`: `accepted` for the privacy notice (legal rule N2).
 * 6. `in_the_future`: `occurredAt` is ahead of now by more than the skew window.
 * 7. `unknown_purpose`: no manifest of the app ever declared the purpose, or the app has no
 *    policy version for the document.
 * 8. `deadline_too_late`: a request's deadline lies more than {@link MAX_REQUEST_DEADLINE_MS}
 *    after the request (legal rule R1: one month).
 * 9. `wrong_instrument`: the event type does not fit the instrument the purpose has in the
 *    published manifest (`granted` and `withdrawn` are for `consent`, `objected` for
 *    `legitimate_interest` and `source_terms`).
 */
export async function screen(
  store: PolicyStore,
  app: string,
  events: readonly EventRecord[],
  options: IntakeOptions,
): Promise<(EventRejectionReason | null)[]> {
  const purposes = new Set<string>();
  const documents = new Set<string>();
  for (const event of events) {
    const purpose = purposeOf(event);
    if (purpose !== undefined) purposes.add(purpose);
    if (isDocumentEvent(event)) documents.add(event.document);
  }
  const [knownPurposes, knownDocuments, published] = await Promise.all([
    store.knownPurposes(app, [...purposes]),
    store.knownDocuments(app, [...documents]),
    purposes.size === 0 ? null : store.getPublishedManifest(app),
  ]);
  const instruments = new Map(
    (published?.manifest.purposes ?? []).map((purpose) => [purpose.id, purpose.instrument]),
  );
  const latest = options.now + options.skewWindowMs;
  return events.map((event) => {
    if (foreign(app, event)) return "foreign_app";
    if (event.origin !== "app") return "origin_not_allowed";
    if (!hasRequiredAuthority(event)) return "missing_authority";
    const act = {
      type: event.type,
      subject: event.subject,
      actor: event.actor,
      document: isDocumentEvent(event) ? event.document : undefined,
    };
    // The rules that need no manifest come before the ones that may change with time.
    const always = recordRefusal(act);
    if (always !== null) return always;
    if (timestampMs(event.occurredAt) > latest) return "in_the_future";
    const purpose = purposeOf(event);
    if (purpose !== undefined && !knownPurposes.has(purpose)) return "unknown_purpose";
    if (isDocumentEvent(event) && !knownDocuments.has(event.document)) return "unknown_purpose";
    if (
      isRequestEvent(event) &&
      "deadline" in event &&
      timestampMs(event.deadline) > timestampMs(event.occurredAt) + MAX_REQUEST_DEADLINE_MS
    ) {
      return "deadline_too_late";
    }
    return purpose === undefined ? null : recordRefusal(act, instruments.get(purpose));
  });
}

/**
 * Takes a batch from an app: computes the IDs, screens the events, stores the accepted ones and
 * answers one result per event, in request order (protocol §7).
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
      : (
          await store.appendEvents(app, accepted, {
            receivedAt: toTimestamp(options.now),
            skewWindowMs: options.skewWindowMs,
          })
        ).outcomes;
  let next = 0;
  const results = events.map((_event, index): EventResult => {
    const id = ids[index] as EventResult["id"];
    const reason = refusals[index];
    if (reason) return { id, status: "rejected", reason };
    return { id, status: outcomes[next++] ?? "duplicate" };
  });
  return { results };
}
