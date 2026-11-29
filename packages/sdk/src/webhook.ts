/**
 * The webhooks core sends to the app (protocol §10): `sync.poke`, `policy.published` and
 * `request.created`. The request has been verified before anything here runs.
 */
import {
  toTimestamp,
  WebhookSchema,
  type PolicyPublishedWebhook,
  type RequestCreatedWebhook,
  type Webhook,
} from "@consentedge/schema";
import * as v from "valibot";
import type { Context } from "./context.ts";
import { openRequest } from "./requests.ts";
import { saveDocumentVersion } from "./state/snapshot.ts";
import { refreshManifest, sync } from "./sync.ts";

/** How long a handled webhook ID is remembered. */
const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;

/** Lets work outlive the response, as a Worker's `ExecutionContext` does. */
export interface Deferrer {
  waitUntil(promise: Promise<unknown>): void;
}

/** What became of a webhook. */
export type WebhookOutcome =
  | { status: "handled"; type: Webhook["type"] }
  | { status: "deferred"; type: Webhook["type"] }
  | { status: "duplicate"; type: Webhook["type"] }
  | { status: "invalid" };

async function policyPublished(ctx: Context, webhook: PolicyPublishedWebhook): Promise<void> {
  await saveDocumentVersion(ctx, {
    document: webhook.document,
    locale: webhook.locale,
    region: webhook.region,
    policy: webhook.policy,
    revision: webhook.revision,
    manifest: webhook.manifest,
    effectiveAt: webhook.effectiveAt,
    tier: webhook.tier,
    noticeFrom: webhook.noticeFrom,
  });
  // The manifest that came into force with it. A purpose whose revision rose now reads its old
  // grants as outdated, which makes it a pending prompt: nothing has to be rewritten.
  try {
    await refreshManifest(ctx);
  } catch (error) {
    // The scheduled sync fetches it again.
    ctx.report("webhook", error);
  }
}

async function requestCreated(ctx: Context, webhook: RequestCreatedWebhook): Promise<void> {
  const opened = await openRequest(ctx, webhook.kind, webhook);
  if (opened !== "created") return;
  await ctx.options.onRequestCreated?.({
    id: webhook.request,
    kind: webhook.kind,
    subject: webhook.subject,
    ...(webhook.purpose === undefined ? {} : { purpose: webhook.purpose }),
    deadline: webhook.deadline,
  });
}

/**
 * Handles a verified webhook body.
 *
 * - `sync.poke`: exchanges the named subjects' events with core. Withdrawals that arrive switch
 *   the purpose off and run its deletion callback.
 * - `policy.published`: stores the document's new version, revision and tier and refreshes the
 *   published manifest. The webhook is a hint: every full sync reads the versions in force too.
 * - `request.created`: records the request as pending and tells the app (`onRequestCreated`).
 *   The scheduled run fulfils it unless core starts it first through `/export` or `/erase`.
 *
 * A webhook ID handled before is ignored. With a `deferrer`, a poke's sync runs after the
 * response; a failed sync is then caught up by the scheduled run.
 */
export async function handleWebhook(
  ctx: Context,
  body: string,
  deferrer?: Deferrer,
): Promise<WebhookOutcome> {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { status: "invalid" };
  }
  const parsed = v.safeParse(WebhookSchema, json);
  if (!parsed.success) return { status: "invalid" };
  const webhook = parsed.output;
  const { db, t } = ctx;

  const seen = await db
    .prepare(`SELECT 1 AS seen FROM ${t.seen} WHERE kind = 'webhook' AND id = ?`)
    .bind(webhook.id)
    .first();
  if (seen) return { status: "duplicate", type: webhook.type };

  let deferred = false;
  switch (webhook.type) {
    case "sync.poke": {
      const run = sync(ctx, { subjects: webhook.subjects });
      if (deferrer) {
        deferrer.waitUntil(run);
        deferred = true;
      } else {
        await run;
      }
      break;
    }
    case "policy.published":
      await policyPublished(ctx, webhook);
      break;
    case "request.created":
      await requestCreated(ctx, webhook);
      break;
  }

  // Remembered only now: if handling threw, core's retry is handled again.
  await db
    .prepare(`INSERT OR IGNORE INTO ${t.seen} (kind, id, expires_at) VALUES ('webhook', ?, ?)`)
    .bind(webhook.id, toTimestamp(ctx.now() + REMEMBER_MS))
    .run();
  return { status: deferred ? "deferred" : "handled", type: webhook.type };
}
