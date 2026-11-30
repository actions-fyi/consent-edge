/**
 * What follows from request events once they are stored (protocol §7, "Erasure"; §11). One
 * place, reached by every path that stores an event: what core records itself, and what the app
 * and the middleware submit.
 *
 * - A request the middleware recorded (an anonymous visitor asks for erasure on the site) becomes
 *   a request core follows: it is handed to the app like one filed in the privacy portal.
 * - A completed erasure of everything removes what core keeps beside the records: the proofs of
 *   consent of the party, and of every visitor a merge linked to it. The grants end by the rule
 *   of the schema package (`erasurePosition`), for core, the middleware and the app alike.
 */
import type { StoredEvent } from "@consentedge/schema";
import type { Store } from "../store/index.ts";
import { enqueueDispatch, enqueueWebhook, type WebhookQueue } from "../webhooks/messages.ts";

/** What the follow-up needs from its surroundings. */
export interface StoredContext {
  store: Store;
  queue: WebhookQueue;
  /** Core's origin, when a request is at hand. */
  origin?: string | undefined;
}

/**
 * Removes what core keeps beside the records of a party whose erasure of everything is
 * completed: its proofs of consent and those of the visitors its `merged` records link. The
 * visitor's proof is the same human's interaction trace. Returns how many proofs went.
 */
export async function eraseProofs(
  store: Store,
  app: string,
  subject: string,
  events: readonly StoredEvent[],
): Promise<number> {
  const subjects = new Set([subject]);
  for (const event of events) {
    if (event.type === "merged" && event.subject === subject) subjects.add(event.from);
  }
  let removed = 0;
  for (const each of subjects) removed += await store.deleteProofs(app, each);
  return removed;
}

async function trackRequest(
  context: StoredContext,
  app: string,
  event: Extract<StoredEvent, { type: "request_export" | "request_erasure" }>,
): Promise<void> {
  if ((await context.store.getRequest(event.request)) !== null) return;
  const kind = event.type === "request_export" ? "export" : "erasure";
  const declaration = event.type === "request_erasure" ? (event.declaration ?? null) : null;
  await context.store.createRequest({
    id: event.request,
    app,
    subject: event.subject,
    kind,
    declaration,
    deadline: event.deadline,
    event: event.id,
    createdAt: event.occurredAt,
  });
  await enqueueDispatch(context.queue, event.request, context.origin);
  await enqueueWebhook(
    context.queue,
    app,
    {
      type: "request.created",
      request: event.request,
      kind,
      subject: event.subject,
      ...(declaration === null ? {} : { declaration }),
      deadline: event.deadline,
    },
    context.origin,
  );
}

/**
 * Runs the follow-up for events that were just stored for `app`. Events that were known before
 * are not passed: their follow-up ran when they were stored.
 */
export async function afterStored(
  context: StoredContext,
  app: string,
  events: readonly StoredEvent[],
): Promise<void> {
  for (const event of events) {
    if (
      (event.type === "request_export" || event.type === "request_erasure") &&
      event.origin === "gate"
    ) {
      // The app tracks its own requests, and core files the portal's. Only the middleware's
      // would be heard by nobody.
      await trackRequest(context, app, event);
    }
  }
  const completed = events.filter((event) => event.type === "request_completed");
  for (const subject of new Set(completed.map((event) => event.subject))) {
    const all = await context.store.subjectEvents(app, subject);
    const erasures = new Set(
      all
        .filter((event) => event.type === "request_erasure" && event.declaration === undefined)
        .map((event) => (event.type === "request_erasure" ? event.request : "")),
    );
    const erased = completed.some(
      (event) =>
        event.type === "request_completed" &&
        event.subject === subject &&
        erasures.has(event.request),
    );
    if (erased) await eraseProofs(context.store, app, subject, all);
  }
}
