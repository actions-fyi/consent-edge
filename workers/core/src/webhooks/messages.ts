/**
 * What travels on the webhook queue (architecture: "Queues: webhook delivery, with a dead-letter
 * queue"). A request handler only enqueues; delivery happens in the queue consumer, so no request
 * waits for an app or for a notifier (protocol §11, "Webhooks").
 */
import type { Notification } from "@consentedge/plugin-api";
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

/** Tell the notifier plugins about something, e.g. a policy version that awaits approval. */
export interface NotifyMessage {
  kind: "notify";
  notification: Notification;
  origin?: string;
}

/**
 * Tell the middleware of the app's site that records of subjects changed without it: something
 * core recorded itself, or the app recorded (protocol §11, "Webhooks").
 */
export interface GatePokeMessage {
  kind: "gate.poke";
  app: string;
  /** The poke's `id`: the same for every attempt. */
  id: string;
  origin?: string;
  subjects: string[];
}

/** Any message on the webhook queue. */
export type QueueMessage = WebhookMessage | DispatchMessage | NotifyMessage | GatePokeMessage;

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
  v.object({
    kind: v.literal("gate.poke"),
    app: v.string(),
    id: v.string(),
    origin: v.exactOptional(v.string()),
    subjects: v.array(v.string()),
  }),
  v.object({
    kind: v.literal("notify"),
    notification: v.looseObject({ type: v.string(), app: v.string() }),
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

/**
 * Enqueues a poke for the middleware of the app's site. It is a message of its own, so that the
 * app and the middleware are each tried until they took theirs.
 */
export async function enqueueGatePoke(
  queue: WebhookQueue,
  app: string,
  subjects: string[],
  origin?: string,
): Promise<void> {
  await queue.send({
    kind: "gate.poke",
    app,
    id: crypto.randomUUID(),
    ...(origin === undefined ? {} : { origin }),
    subjects,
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

/** Enqueues a notification for the notifier plugins of the deployment. */
export async function enqueueNotification(
  queue: WebhookQueue,
  notification: Notification,
  origin?: string,
): Promise<void> {
  await queue.send({
    kind: "notify",
    notification,
    ...(origin === undefined ? {} : { origin }),
  });
}
