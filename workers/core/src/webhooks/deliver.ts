/**
 * Delivery of webhooks to an app (protocol §11: `sync.poke`, `policy.in_force`,
 * `request.created`): a signed `POST` to `/webhooks` under the app's base URL. And delivery of a
 * `sync.poke` to the middleware of the app's site.
 */
import {
  APP_ROUTES,
  GATE_WELL_KNOWN,
  PROTOCOL_VERSION,
  SyncPokeWebhookSchema,
  toTimestamp,
  WebhookSchema,
} from "@consentedge/schema";
import * as v from "valibot";
import type { AppStore } from "../store/index.ts";
import type { GatePokeMessage, WebhookMessage } from "./messages.ts";
import { callApp, sendSigned, type OutboundContext } from "./outbound.ts";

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

/**
 * Attempts to tell the middleware of the app's site that records of subjects changed (protocol
 * §11, "Webhooks"): the `sync.poke` body, signed, to the middleware's poke path. Dropped when the
 * app has no site registered. The middleware then asks core for the state of each party named,
 * so a repeated poke changes nothing.
 */
export async function deliverGatePoke(
  context: OutboundContext & { store: AppStore },
  message: GatePokeMessage,
): Promise<DeliveryOutcome> {
  const app = await context.store.getApp(message.app);
  if (!app || app.gateOrigin === null) return "dropped";
  const body = v.safeParse(SyncPokeWebhookSchema, {
    type: "sync.poke",
    subjects: message.subjects,
    v: PROTOCOL_VERSION,
    id: message.id,
    sentAt: toTimestamp(context.deps.now()),
  });
  if (!body.success) return "dropped";
  try {
    const response = await sendSigned(
      context,
      app.id,
      "POST",
      `${app.gateOrigin}${GATE_WELL_KNOWN.poke}`,
      body.output,
    );
    return response.ok ? "delivered" : "retry";
  } catch {
    return "retry";
  }
}
