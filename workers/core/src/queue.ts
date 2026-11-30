/**
 * The queue consumer of core (architecture, "Storage": "Queues: webhook delivery, with a
 * dead-letter queue"). It delivers webhooks, pokes the middleware of a site, hands data-subject
 * requests to apps and runs the notifier plugins, so that no request to core ever waits for an app or a notifier (protocol §11).
 *
 * A message that cannot be delivered is retried with a growing delay. After the retries the
 * queue's configuration allows (`max_retries` in `wrangler.jsonc`), the platform moves it to the
 * dead-letter queue.
 */
import * as v from "valibot";
import { defaultDeps } from "./deps.ts";
import type { Deps } from "./env.ts";
import type { Notification } from "@consentedge/plugin-api";
import { notifyAll } from "./plugins/notify.ts";
import { dispatchRequest } from "./requests/service.ts";
import { ensureSchema, openStore } from "./store/index.ts";
import { deliverGatePoke, deliverWebhook } from "./webhooks/deliver.ts";
import { QueueMessageSchema, type QueueMessage } from "./webhooks/messages.ts";

/** Seconds to wait before the next attempt: 30 s, doubling, at most one hour. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, Math.min(attempts, 12) - 1));
}

/**
 * Handles a batch from the webhook queue. Each message is settled on its own: acknowledged when
 * delivered or when there is nobody to deliver to, retried otherwise. A message core cannot read
 * is acknowledged, because no retry would make it readable.
 */
export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: Env,
  _ctx?: ExecutionContext,
  deps: Deps = defaultDeps(),
): Promise<void> {
  await ensureSchema(env);
  const store = openStore(env);
  for (const message of batch.messages) {
    const parsed = v.safeParse(QueueMessageSchema, message.body);
    if (!parsed.success) {
      message.ack();
      continue;
    }
    const body = parsed.output as QueueMessage;
    const origin = (body.origin ?? env.CORE_ORIGIN ?? "").trim().replace(/\/+$/, "");
    let settled: boolean;
    if (body.kind === "notify") {
      // Nothing is signed for a notifier, so no origin is needed.
      settled = await notifyAll(store, deps, env.CACHE, body.notification as Notification);
    } else if (origin === "") {
      // Without an origin core cannot say who signs. Set CORE_ORIGIN; until then, keep trying.
      settled = false;
    } else {
      const context = { env, deps, origin, store };
      settled =
        body.kind === "webhook"
          ? (await deliverWebhook(context, body)) !== "retry"
          : body.kind === "gate.poke"
            ? (await deliverGatePoke(context, body)) !== "retry"
            : (await dispatchRequest(context, body.request)) !== "retry";
    }
    if (settled) message.ack();
    else message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
  }
}
