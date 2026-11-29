/**
 * Event intake (protocol §6, §7: "`POST /v1/events`: submit a batch. Idempotent by event ID").
 */
import {
  eventId,
  EventsBatchRequestSchema,
  hasRequiredAuthority,
  isDocumentEvent,
  parsePurpose,
  subjectApp,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type {
  EVENT_REJECTION_REASONS,
  EventRecord,
  EventResult,
  EventsBatchResponse,
  StoredEvent,
} from "@consentedge/schema";
import * as v from "valibot";
import { HttpProblem } from "../http/problem.ts";
import { inputIssues } from "../http/validate.ts";
import type { EventStore, PolicyStore } from "../store/index.ts";

/** Why a well-formed event is refused. */
export type EventRejectionReason = (typeof EVENT_REJECTION_REASONS)[number];

/** What intake needs to know about the moment and the deployment. */
export interface IntakeOptions {
  /** Now, in milliseconds since the epoch. */
  now: number;
  /** Skew window (protocol §6), in milliseconds. */
  skewWindowMs: number;
}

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
 * 4. `in_the_future`: `occurredAt` is ahead of now by more than the skew window.
 * 5. `unknown_purpose`: no manifest of the app ever declared the purpose, or the app has no
 *    policy version for the document.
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
  const [knownPurposes, knownDocuments] = await Promise.all([
    store.knownPurposes(app, [...purposes]),
    store.knownDocuments(app, [...documents]),
  ]);
  const latest = options.now + options.skewWindowMs;
  return events.map((event) => {
    if (foreign(app, event)) return "foreign_app";
    if (event.origin !== "app") return "origin_not_allowed";
    if (!hasRequiredAuthority(event)) return "missing_authority";
    if (timestampMs(event.occurredAt) > latest) return "in_the_future";
    const purpose = purposeOf(event);
    if (purpose !== undefined && !knownPurposes.has(purpose)) return "unknown_purpose";
    if (isDocumentEvent(event) && !knownDocuments.has(event.document)) return "unknown_purpose";
    return null;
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
