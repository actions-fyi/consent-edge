/**
 * The queue consumer of core (architecture, "Storage": "Queues: webhook delivery, with a
 * dead-letter queue"). It delivers webhooks, pokes the middleware of a site, hands data-subject
 * requests to apps and runs the notifier plugins, so that no request to core ever waits for an app or a notifier (protocol §11).
 *
 * A message that cannot be delivered is retried with a growing delay. After the retries the
 * queue's configuration allows (`max_retries` in `wrangler.jsonc`), the platform moves it to the
 * dead-letter queue. Core consumes that queue too: it keeps each such message in the database,
 * and the scheduled run offers it again until it is taken (protocol §11, "Waiting records").
 * Nothing is lost in a dead-letter queue.
 */
import * as v from "valibot";
import { defaultDeps } from "./deps.ts";
import type { Deps } from "./env.ts";
import type { Notification } from "@consentedge/plugin-api";
import { notifyAll } from "./plugins/notify.ts";
import { dispatchRequest } from "./requests/service.ts";
import { toTimestamp } from "@consentedge/schema";
import { ensureSchema, openStore, type Store } from "./store/index.ts";
import { deliverGatePoke, deliverWebhook } from "./webhooks/deliver.ts";
import { QueueMessageSchema, type QueueMessage } from "./webhooks/messages.ts";

/** Seconds to wait before the next attempt: 30 s, doubling, at most one hour. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, Math.min(attempts, 12) - 1));
}

/**
 * True for the name of a dead-letter queue. The deploy step names the dead-letter queue after
 * the webhook queue with `-dlq` appended (`scripts/deploy-config.mjs`).
 */
export function isDeadLetterQueue(name: string): boolean {
  return name.endsWith("-dlq");
}

/**
 * Attempts what one queue message asks for. True when it is settled: delivered, or there is
 * nobody to deliver to. False when it must be tried again.
 */
export async function deliverMessage(
  env: Env,
  store: Store,
  deps: Deps,
  body: QueueMessage,
): Promise<boolean> {
  if (body.kind === "notify") {
    // Nothing is signed for a notifier, so no origin is needed.
    return notifyAll(store, deps, env.CACHE, body.notification as Notification);
  }
  const origin = (body.origin ?? env.CORE_ORIGIN ?? "").trim().replace(/\/+$/, "");
  // Without an origin core cannot say who signs. Set CORE_ORIGIN; until then, keep trying.
  if (origin === "") return false;
  const context = { env, deps, origin, store };
  if (body.kind === "webhook") return (await deliverWebhook(context, body)) !== "retry";
  if (body.kind === "gate.poke") return (await deliverGatePoke(context, body)) !== "retry";
  return (await dispatchRequest(context, body.request)) !== "retry";
}

/**
 * Keeps the messages of a dead-letter batch in the database and acknowledges each once it is
 * kept. A message that could not be kept is retried, so it stays in the queue. A message core
 * cannot read is acknowledged: nobody could ever deliver it.
 */
async function holdDeadLetters(
  batch: MessageBatch<unknown>,
  store: Store,
  now: number,
): Promise<void> {
  for (const message of batch.messages) {
    const parsed = v.safeParse(QueueMessageSchema, message.body);
    if (!parsed.success) {
      message.ack();
      continue;
    }
    const body = parsed.output;
    try {
      await store.holdMessage({
        id: message.id,
        kind: body.kind,
        app: body.kind === "webhook" || body.kind === "gate.poke" ? body.app : null,
        body,
        since: toTimestamp(message.timestamp),
        nextTryAt: toTimestamp(now),
      });
      message.ack();
    } catch {
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    }
  }
}

/** Most waiting messages one scheduled run offers again. */
export const WAITING_RETRY_LIMIT = 50;

/**
 * Offers the waiting messages that are due again (scheduled). A message that is settled is
 * forgotten; one that is not waits longer before its next try, at most one hour. Returns how
 * many were settled and how many still wait.
 */
export async function retryWaiting(
  env: Env,
  store: Store,
  deps: Deps,
): Promise<{ delivered: number; waiting: number }> {
  const due = await store.dueMessages(toTimestamp(deps.now()), WAITING_RETRY_LIMIT);
  let delivered = 0;
  for (const message of due) {
    const parsed = v.safeParse(QueueMessageSchema, message.body);
    const settled = parsed.success
      ? await deliverMessage(env, store, deps, parsed.output as QueueMessage).catch(() => false)
      : false;
    if (settled) {
      await store.releaseMessage(message.id);
      delivered += 1;
    } else {
      const delayMs = retryDelaySeconds(message.attempts + 1) * 1000;
      await store.deferMessage(message.id, toTimestamp(deps.now() + delayMs));
    }
  }
  return { delivered, waiting: (await store.countMessages()).waiting };
}

/**
 * Handles a batch from the webhook queue. Each message is settled on its own: acknowledged when
 * delivered or when there is nobody to deliver to, retried otherwise. A message core cannot read
 * is acknowledged, because no retry would make it readable. A batch from the dead-letter queue
 * is kept for the scheduled run instead ({@link holdDeadLetters}).
 */
export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: Env,
  _ctx?: ExecutionContext,
  deps: Deps = defaultDeps(),
): Promise<void> {
  await ensureSchema(env);
  const store = openStore(env);
  if (isDeadLetterQueue(batch.queue)) {
    await holdDeadLetters(batch, store, deps.now());
    return;
  }
  for (const message of batch.messages) {
    const parsed = v.safeParse(QueueMessageSchema, message.body);
    if (!parsed.success) {
      message.ack();
      continue;
    }
    const settled = await deliverMessage(env, store, deps, parsed.output as QueueMessage);
    if (settled) message.ack();
    else message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
  }
}
