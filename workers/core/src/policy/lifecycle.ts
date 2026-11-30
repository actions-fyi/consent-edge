/**
 * The lifecycle of a policy version (protocol §6): `pending` → `approved` → `in_force`;
 * `pending` → `rejected`; `superseded` when a later version takes its place.
 */
import {
  canTransition,
  isDueToComeIntoForce,
  missingVariables,
  parseTemplate,
  policyVariables,
  templateVariables,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type { PolicyVersion, Timestamp, VariableValues } from "@consentedge/schema";
import { HttpProblem } from "../http/problem.ts";
import type { PolicyRow, RightsSectionSetting, Store } from "../store/index.ts";
import { enqueueNotification, enqueueWebhook, type WebhookQueue } from "../webhooks/messages.ts";
import { compareWithInForce, policyOf } from "./observe.ts";

/** What a lifecycle move needs from its surroundings. */
export interface LifecycleContext {
  store: Store;
  queue: WebhookQueue;
  /** Now, in milliseconds since the epoch. */
  now: number;
  /** Core's origin, when a request is at hand. */
  origin?: string | undefined;
}

function notFound(): HttpProblem {
  return new HttpProblem("not_found", { detail: "No such policy version." });
}

function invalidTransition(from: string, to: string): HttpProblem {
  return new HttpProblem("invalid_transition", {
    detail: `A version that is ${from} cannot become ${to}.`,
    extensions: { from, to },
  });
}

/**
 * The variables a version must be approved with: those its policy uses, in every branch, and
 * those the deployment's rights sections use (protocol §4, §6). Sorted.
 */
export function requiredVariables(
  row: Pick<PolicyRow, "content">,
  rights: readonly RightsSectionSetting[],
): string[] {
  const names = new Set(policyVariables(policyOf(row)));
  for (const section of rights) {
    if (parseTemplate(section.markdown).issues.length > 0) continue;
    for (const name of templateVariables(section.markdown)) names.add(name);
  }
  return [...names].toSorted();
}

/** What an approval names. */
export interface Approval {
  variables: VariableValues;
  /** From when the version is in force; now if absent. */
  effectiveAt?: Timestamp | undefined;
  /** The identity of the privacy contact. */
  approvedBy: string;
  rights: readonly RightsSectionSetting[];
}

/**
 * Approves a pending version (protocol §6) and, when its effective date has come, brings it into
 * force at once. Answers:
 *
 * - `not_found` when the app has no such version;
 * - `invalid_transition` when it is not pending;
 * - `invalid_policy` when the change against the version in force breaks a revision rule
 *   (protocol §5): compared again now, because the version in force may have changed since the
 *   content was first seen;
 * - `invalid_request` with `missing` when a variable has no value.
 *
 * Only the values of variables the version needs are kept: they are what is approved.
 */
export async function approvePolicy(
  context: LifecycleContext,
  app: string,
  number: number,
  approval: Approval,
): Promise<PolicyVersion> {
  const { store } = context;
  const row = await store.getPolicy(app, number);
  if (!row) throw notFound();
  if (!canTransition(row.version.state, "approved")) {
    throw invalidTransition(row.version.state, "approved");
  }
  const { comparison } = await compareWithInForce(store, app, policyOf(row));
  if (comparison.errors.length > 0) {
    throw new HttpProblem("invalid_policy", {
      detail: "The change breaks the revision rules. Correct the policy; it gets a new version.",
      extensions: { errors: comparison.errors },
    });
  }
  const required = requiredVariables(row, approval.rights);
  const missing = missingVariables(required, approval.variables);
  if (missing.length > 0) {
    throw new HttpProblem("invalid_request", {
      detail: "Every variable the policy uses needs a value.",
      extensions: { code: "missing_variables", missing },
    });
  }
  const variables: VariableValues = {};
  for (const name of required) variables[name] = approval.variables[name] ?? "";
  const approvedAt = toTimestamp(context.now);
  const effectiveAt =
    approval.effectiveAt !== undefined && timestampMs(approval.effectiveAt) > context.now
      ? approval.effectiveAt
      : approvedAt;
  const moved = await store.approvePolicy(app, number, {
    variables,
    approvedBy: approval.approvedBy,
    approvedAt,
    effectiveAt,
  });
  if (!moved) {
    const current = await store.getPolicy(app, number);
    throw invalidTransition(current?.version.state ?? "superseded", "approved");
  }
  if (isDueToComeIntoForce("approved", effectiveAt, context.now)) {
    await bringIntoForce(context, app, number);
  }
  const after = await store.getPolicy(app, number);
  if (!after) throw notFound();
  return after.version;
}

/** Rejects a pending version (protocol §6). `rejected` is final. */
export async function rejectPolicy(
  context: LifecycleContext,
  app: string,
  number: number,
  by: string,
): Promise<PolicyVersion> {
  const row = await context.store.getPolicy(app, number);
  if (!row) throw notFound();
  if (!canTransition(row.version.state, "rejected")) {
    throw invalidTransition(row.version.state, "rejected");
  }
  const moved = await context.store.rejectPolicy(app, number, by, toTimestamp(context.now));
  const after = await context.store.getPolicy(app, number);
  if (!after) throw notFound();
  if (!moved) throw invalidTransition(after.version.state, "rejected");
  return after.version;
}

/**
 * Tells the app and the notifiers that a version is in force: the `policy.in_force` webhook and
 * the notification, enqueued once per version. If enqueuing fails the mark is taken back and the
 * next scheduled run tries again.
 */
export async function announce(context: LifecycleContext, row: PolicyRow): Promise<boolean> {
  const { app, number, root, tier, effectiveAt } = row.version;
  const at = toTimestamp(context.now);
  if (!(await context.store.markAnnounced(app, number, at))) return false;
  try {
    await enqueueWebhook(
      context.queue,
      app,
      {
        type: "policy.in_force",
        app,
        number,
        root,
        effectiveAt: effectiveAt ?? row.inForceAt ?? at,
        tier,
      },
      context.origin,
    );
  } catch {
    await context.store.clearAnnounced(app, number);
    return false;
  }
  try {
    await enqueueNotification(
      context.queue,
      { type: "policy.in_force", app, number, root, tier },
      context.origin,
    );
  } catch {
    // The app was told; a notifier that missed it loses nothing a dashboard does not show.
  }
  return true;
}

/**
 * Brings an approved version into force (protocol §6). The version that was in force, and
 * earlier versions that still waited, are superseded in the same transaction. An approved
 * version older than the one in force never comes into force: it is superseded instead. Returns
 * true when the version is in force now through this call.
 */
export async function bringIntoForce(
  context: LifecycleContext,
  app: string,
  number: number,
): Promise<boolean> {
  const { store } = context;
  const at = toTimestamp(context.now);
  const inForce = await store.policyInForce(app);
  if (inForce && inForce.version.number > number) {
    await store.supersedePolicy(app, number, at);
    return false;
  }
  if (!(await store.enforcePolicy(app, number, at))) return false;
  const row = await store.getPolicy(app, number);
  if (row) await announce(context, row);
  return true;
}

/**
 * The scheduled part of the lifecycle: brings every approved version that is due into force, in
 * the order of their effective dates, and announces versions in force whose announcement failed
 * earlier. Returns the versions that came into force.
 */
export async function enforceDuePolicies(
  context: LifecycleContext,
): Promise<{ app: string; number: number }[]> {
  const { store } = context;
  const due = await store.findPolicies({
    state: "approved",
    effectiveUntil: toTimestamp(context.now),
  });
  const done: { app: string; number: number }[] = [];
  for (const row of due) {
    const { app, number } = row.version;
    if (await bringIntoForce(context, app, number)) done.push({ app, number });
  }
  for (const row of await store.findPolicies({ unannounced: true })) await announce(context, row);
  return done;
}
