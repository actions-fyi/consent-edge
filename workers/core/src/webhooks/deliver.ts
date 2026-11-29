/**
 * Delivery of webhooks to an app (protocol §10: `sync.poke`, `policy.published`,
 * `request.created`): a signed `POST` to `/webhooks` under the app's base URL.
 */
import { APP_ROUTES, PROTOCOL_VERSION, toTimestamp, WebhookSchema } from "@consentedge/schema";
import * as v from "valibot";
import type { AppStore } from "../store/index.ts";
import type { WebhookMessage } from "./messages.ts";
import { callApp, type OutboundContext } from "./outbound.ts";

/** What one delivery attempt came to. */
export type DeliveryOutcome =
  /** The app answered 2xx. */
  | "delivered"
  /** There is nobody to deliver to: the app is gone, has no base URL, or the body is not a webhook. */
  | "dropped"
  /** The app did not take it; try again later. */
  | "retry";

/**
 * Attempts one delivery. The body carries the envelope `{ v, id, sentAt }`; `id` is the same for
 * every attempt, so an app that handled it may ignore the repeat.
 */
export async function deliverWebhook(
  context: OutboundContext & { store: AppStore },
  message: WebhookMessage,
): Promise<DeliveryOutcome> {
  const app = await context.store.getApp(message.app);
  if (!app || app.baseUrl === null) return "dropped";
  const body = v.safeParse(WebhookSchema, {
    ...message.webhook,
    v: PROTOCOL_VERSION,
    id: message.id,
    sentAt: toTimestamp(context.deps.now()),
  });
  if (!body.success) return "dropped";
  try {
    const response = await callApp(
      context,
      app,
      APP_ROUTES.webhook,
      APP_ROUTES.webhook.path,
      body.output,
    );
    return response?.ok ? "delivered" : "retry";
  } catch {
    return "retry";
  }
}
