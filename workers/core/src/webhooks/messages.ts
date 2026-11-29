/**
 * What travels on the webhook queue (architecture: "Queues: webhook delivery, with a dead-letter
 * queue"). A request handler only enqueues; delivery happens in the queue consumer, so no request
 * waits for an app (protocol §10, "Webhooks from core to the app").
 */
import type { Webhook } from "@consentedge/schema";
import * as v from "valibot";

type WithoutEnvelope<W> = W extends unknown ? Omit<W, "v" | "id" | "sentAt"> : never;

/** A webhook without its envelope; the consumer adds `v`, `id` and `sentAt`. */
export type WebhookPayload = WithoutEnvelope<Webhook>;

/** Deliver a webhook to an app. */
export interface WebhookMessage {
  kind: "webhook";
  app: string;
  /** The webhook's `id`: the same for every attempt, so the app can ignore a repeat. */
  id: string;
  /** Core's origin as the enqueuing request saw it; the issuer of the signature. */
  origin?: string;
  webhook: WebhookPayload;
}

/** Hand a data-subject request to the app's `/export` or `/erase` endpoint. */
export interface DispatchMessage {
  kind: "request.dispatch";
  /** Core's request ID. */
  request: string;
  origin?: string;
}

/** Any message on the webhook queue. */
export type QueueMessage = WebhookMessage | DispatchMessage;

/** Valibot schema for the outer shape of a queue message; the payload is checked on delivery. */
export const QueueMessageSchema = v.variant("kind", [
  v.object({
    kind: v.literal("webhook"),
    app: v.string(),
    id: v.string(),
    origin: v.exactOptional(v.string()),
    webhook: v.looseObject({ type: v.string() }),
  }),
  v.object({
    kind: v.literal("request.dispatch"),
    request: v.string(),
    origin: v.exactOptional(v.string()),
  }),
]);

/** The producer side of the queue, as far as core uses it. */
export type WebhookQueue = Pick<Queue<QueueMessage>, "send">;

/**
 * Enqueues a webhook for an app. `origin` is core's origin when a request is at hand; without it
 * the consumer uses the variable `CORE_ORIGIN`.
 */
export async function enqueueWebhook(
  queue: WebhookQueue,
  app: string,
  webhook: WebhookPayload,
  origin?: string,
): Promise<void> {
  await queue.send({
    kind: "webhook",
    app,
    id: crypto.randomUUID(),
    ...(origin === undefined ? {} : { origin }),
    webhook,
  });
}

/** Enqueues the hand-over of a request to its app. */
export async function enqueueDispatch(
  queue: WebhookQueue,
  request: string,
  origin?: string,
): Promise<void> {
  await queue.send({
    kind: "request.dispatch",
    request,
    ...(origin === undefined ? {} : { origin }),
  });
}
