/**
 * Variable values that changed after approval (protocol §6, "A change of values"). The values a
 * version was approved with are part of the version. When a setting gives one of them another
 * value, core makes a new pending version of the same text, for the privacy contact to approve
 * with the new values. So a contact changes in the dashboard, and the app does not redeploy.
 */
import { toTimestamp, type PolicyVersion } from "@consentedge/schema";
import type { AppRecord, PolicyRow, Store } from "../store/index.ts";
import type { WebhookQueue } from "../webhooks/messages.ts";
import { observePolicy } from "./observe.ts";
import { variablesFor, type Settings } from "./settings.ts";

/** What proposing needs from its surroundings. */
export interface ValuesContext {
  store: Store;
  queue: WebhookQueue;
  /** Now, in milliseconds since the epoch. */
  now: number;
  origin?: string | undefined;
}

/**
 * The version whose values count: the newest that is approved and waits for its date, or else
 * the one in force. `null` when the newest version still waits for a decision (it will be
 * approved with the values of then) or when nothing was ever approved.
 */
async function servedVersion(store: Store, app: string): Promise<PolicyRow | null> {
  const latest = await store.latestPolicy(app);
  if (!latest || latest.version.state === "pending") return null;
  if (latest.version.state === "approved") return latest;
  return store.policyInForce(app);
}

/** The names whose value in the settings is not the one the version was approved with. Sorted. */
export function changedValues(
  approved: Readonly<Record<string, string>> | null,
  current: Readonly<Record<string, string>>,
): string[] {
  return Object.keys(approved ?? {})
    .filter((name) => Object.hasOwn(current, name) && current[name] !== approved?.[name])
    .toSorted();
}

/**
 * Makes a pending version of an app's served text when the settings give a variable it uses
 * another value than it was approved with. Returns the new version, or `null` when nothing
 * changed for the app. The version in force stays in force, with the values it was approved
 * with, until the privacy contact approves the new one.
 */
export async function proposeChangedValues(
  context: ValuesContext,
  app: AppRecord,
  settings: Pick<Settings, "variables">,
): Promise<PolicyVersion | null> {
  const served = await servedVersion(context.store, app.id);
  if (!served) return null;
  if (changedValues(served.version.variables, variablesFor(settings, app)).length === 0) {
    return null;
  }
  const response = await observePolicy(
    context,
    app.id,
    served.content,
    served.version.source,
    toTimestamp(context.now),
    context.origin,
    { again: true },
  );
  return response.status === "created" ? response.version : null;
}
