/**
 * Events core records itself (protocol §6: "`origin` is `app`, `core` or `gate`"): what a user
 * does in the user dashboard, and the completion of requests. They go into the same log as the
 * events apps submit, and the app learns of them by `sync.poke` and at its next sync.
 */
import { EventSchema, eventId, toTimestamp } from "@consentedge/schema";
import type { EventInput, StoredEvent } from "@consentedge/schema";
import * as v from "valibot";
import type { Store } from "../store/index.ts";
import { enqueueWebhook, type WebhookQueue } from "../webhooks/messages.ts";

/** What recording needs from its surroundings. */
export interface RecordContext {
  store: Store;
  queue: WebhookQueue;
  /** Now, in milliseconds since the epoch. */
  now: number;
  skewWindowMs: number;
  /** Core's origin, when a request is at hand. */
  origin?: string;
}

/** An event core records: any event, with `origin` fixed to `core`. */
export type CoreEventInput = EventInput & { origin: "core" };

/**
 * Stores an event of origin `core` for `app` and enqueues a `sync.poke` for its subject. The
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
  await context.store.appendEvents(app, [stored], {
    receivedAt: toTimestamp(context.now),
    skewWindowMs: context.skewWindowMs,
  });
  await enqueueWebhook(
    context.queue,
    app,
    { type: "sync.poke", subjects: [stored.subject] },
    context.origin,
  );
  return stored;
}
