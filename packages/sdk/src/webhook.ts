/**
 * The webhooks core sends to the app (protocol §11): `sync.poke`, `policy.in_force`,
 * `request.created` and `deletion_task.done`. The request has been verified before anything
 * here runs.
 */
import { WebhookSchema, type Webhook } from "@consentedge/schema";
import * as v from "valibot";
import type { Instance } from "./instance.ts";
import { openRequest, processRequest } from "./requests.ts";
import { refreshPolicy } from "./state/policy.ts";
import { sync } from "./sync.ts";
import { finishTask } from "./tasks.ts";

/** How long a handled webhook ID is remembered. */
const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;

/** What became of a webhook. */
export type WebhookOutcome =
  | { status: "handled"; type: Webhook["type"] }
  | { status: "duplicate"; type: Webhook["type"] }
  | { status: "invalid" };

/**
 * Handles a verified webhook body.
 *
 * - `sync.poke`: exchanges the named subjects' events with core, after the response. Withdrawals
 *   that arrive switch the declaration off and delete the data labelled with it.
 * - `policy.in_force`: reads the policy version in force from core. The webhook is a hint: every
 *   sync reads it too.
 * - `request.created`: records the request as pending and starts on it after the response. Core
 *   also starts it through `/export` or `/erase`; both lead to the same request.
 * - `deletion_task.done`: the privacy contact deleted what a holding names. The holding is
 *   dropped and the task closed. The scheduled run catches up on one that was lost.
 *
 * A webhook ID handled before is ignored (the ID is the same on every delivery attempt). Work
 * that fails after the response is caught up by the scheduled run: a lost webhook loses time
 * only.
 */
export async function handleWebhook(
  inst: Instance,
  body: string,
  defer: (work: Promise<unknown>) => void,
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
  const remembered = await inst.db
    .prepare(`INSERT OR IGNORE INTO ${inst.t.seen} (kind, id, expires_at) VALUES ('webhook', ?, ?)`)
    .bind(webhook.id, new Date(inst.now() + REMEMBER_MS).toISOString())
    .run();
  if (remembered.meta.changes === 0) return { status: "duplicate", type: webhook.type };
  switch (webhook.type) {
    case "sync.poke":
      defer(sync(inst, { subjects: webhook.subjects }));
      break;
    case "policy.in_force":
      if (webhook.app !== inst.app) return { status: "invalid" };
      defer(
        refreshPolicy(inst).catch((error: unknown) => {
          inst.report("webhook", error);
        }),
      );
      break;
    case "request.created": {
      const opened = await openRequest(inst, webhook.kind, webhook);
      if (opened === "created") defer(processRequest(inst, webhook.request));
      break;
    }
    case "deletion_task.done":
      await finishTask(inst, {
        task: webhook.task,
        subject: webhook.subject,
        declaration: webhook.declaration,
        target: webhook.target,
        ref: webhook.ref,
      });
      break;
  }
  return { status: "handled", type: webhook.type };
}
