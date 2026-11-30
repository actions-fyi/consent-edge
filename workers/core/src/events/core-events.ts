/**
 * Events core records itself (protocol §7: `origin` is `app`, `core` or `gate`): what a user
 * does in the privacy portal, and the completion of requests. They go into the same log as the
 * events apps submit, and the app learns of them by `sync.poke` and at its next sync.
 */
import { EventSchema, eventId, toTimestamp } from "@consentedge/schema";
import type { EventInput, StoredEvent } from "@consentedge/schema";
import * as v from "valibot";
import { afterStored } from "../requests/erasure.ts";
import type { Store } from "../store/index.ts";
import { enqueueGatePoke, enqueueWebhook, type WebhookQueue } from "../webhooks/messages.ts";

/** What recording needs from its surroundings. */
export interface RecordContext {
  store: Store;
  queue: WebhookQueue;
  /** Now, in milliseconds since the epoch. */
  now: number;
  /** Core's origin, when a request is at hand. */
  origin?: string | undefined;
}

/** An event core records: any event, with `origin` fixed to `core`. */
export type CoreEventInput = EventInput & { origin: "core" };

/**
 * Stores an event of origin `core` for `app` and enqueues a `sync.poke` for its subject, for the
 * app and for the middleware of its site. The
 * event is validated like any other: it cannot carry anything the schema does not know. The poke
 * is enqueued after the event is stored; if enqueuing fails, the app still finds the event at its
 * next scheduled sync.
 */
export async function recordCoreEvent(
  context: RecordContext,
  app: string,
  input: CoreEventInput,
): Promise<StoredEvent> {
  const event = v.parse(EventSchema, input);
  const stored = { ...event, id: await eventId(event) } as StoredEvent;
  const appended = await context.store.appendEvents(app, [stored], {
    receivedAt: toTimestamp(context.now),
  });
  if (appended.outcomes[0] === "stored") await afterStored(context, app, [stored]);
  await enqueueWebhook(
    context.queue,
    app,
    { type: "sync.poke", subjects: [stored.subject] },
    context.origin,
  );
  // The middleware did not record this either: it is told, so that the change counts at once.
  await enqueueGatePoke(context.queue, app, [stored.subject], context.origin);
  return stored;
}
