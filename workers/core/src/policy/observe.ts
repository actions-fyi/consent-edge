/**
 * New policy content (protocol §6): what the middleware read from the app, or what an
 * administrator wrote. Core keeps every content it has seen, gives each new one the next version
 * number, and compares it with the version in force.
 */
import {
  comparePolicies,
  CONSENTEDGE_SECTION_VERSION,
  hashPolicy,
  isNewPolicyContent,
  nextPolicyVersionNumber,
  parsePrivacyMd,
  snapshotDeclarations,
} from "@consentedge/schema";
import type {
  Policy,
  PolicyComparison,
  PolicyObservedResponse,
  PolicySource,
  Timestamp,
} from "@consentedge/schema";
import type { PolicyRow, PolicyStore, StoredComparison } from "../store/index.ts";
import { enqueueNotification, type WebhookQueue } from "../webhooks/messages.ts";

/** How often creating a version is tried when other requests create versions in between. */
const MAX_ATTEMPTS = 5;

/** What taking in policy content needs from its surroundings. */
export interface ObserveContext {
  store: PolicyStore;
  queue: WebhookQueue;
}

/** The parsed policy of a stored version. Its content was valid when it was stored. */
export function policyOf(row: Pick<PolicyRow, "content">): Policy {
  const parsed = parsePrivacyMd(row.content);
  if (!parsed.ok) throw new Error("A stored policy version no longer parses");
  return parsed.policy;
}

/**
 * The highest revision each declaration of the app ever had in a version that came into force,
 * including declarations the policy no longer has (protocol §5, `declaration_readded`).
 */
export function revisionHistory(versions: readonly PolicyRow[]): Record<string, number> {
  const history: Record<string, number> = {};
  for (const row of versions) {
    if (row.inForceAt === null) continue;
    for (const declaration of row.version.declarations) {
      history[declaration.id] = Math.max(history[declaration.id] ?? 0, declaration.revision);
    }
  }
  return history;
}

/** What core keeps of a comparison. */
export function storedComparison(comparison: PolicyComparison): StoredComparison {
  return {
    reasons: comparison.reasons,
    errors: comparison.errors,
    notes: comparison.notes,
    askAgain: comparison.askAgain,
    declarations: comparison.declarations,
    text: comparison.text,
  };
}

/**
 * Compares a policy with the app's version in force (protocol §5). Without a version in force
 * every declaration is new.
 */
export async function compareWithInForce(
  store: PolicyStore,
  app: string,
  policy: Policy,
): Promise<{ comparison: PolicyComparison; comparedWith: number | null }> {
  const [inForce, versions] = await Promise.all([
    store.policyInForce(app),
    store.listPolicies(app),
  ]);
  const comparison = await comparePolicies(inForce ? policyOf(inForce) : null, policy, {
    history: revisionHistory(versions),
  });
  return { comparison, comparedWith: inForce?.version.number ?? null };
}

/**
 * Takes in the content of an app's policy (protocol §6, §11).
 *
 * - Content that does not parse, or that names another app, answers `invalid` with the issues.
 *   Nothing is stored.
 * - Content whose root is the root of the app's latest version answers `known`.
 * - Anything else becomes a new, pending version with the next number. Earlier versions that
 *   still waited for a decision are superseded: the newest content is the one to decide on. An
 *   approved version that is not yet in force stays as it is.
 * - The privacy contact is told through the queue (`policy.pending`). A notification that cannot
 *   be enqueued is dropped: the version waits in the dashboard either way.
 *
 * `options.again` makes a version of content the app already has: the same text, to be approved
 * again with other variable values (see values.ts).
 */
export async function observePolicy(
  context: ObserveContext,
  app: string,
  content: string,
  source: PolicySource,
  at: Timestamp,
  origin?: string,
  options: { again?: boolean } = {},
): Promise<PolicyObservedResponse> {
  const parsed = parsePrivacyMd(content);
  if (!parsed.ok) {
    return {
      status: "invalid",
      issues: parsed.issues.map(({ code, line, message }) => ({ code, line, message })),
    };
  }
  const { policy } = parsed;
  if (policy.app !== app) {
    return {
      status: "invalid",
      issues: [{ code: "app_mismatch", line: 1, message: "The policy names another app" }],
    };
  }
  const root = await hashPolicy(policy);
  for (let attempt = 1; ; attempt++) {
    const latest = await context.store.latestPolicy(app);
    if (latest && !options.again && !isNewPolicyContent(latest.version, root)) {
      return { status: "known", version: latest.version };
    }
    const { comparison, comparedWith } = await compareWithInForce(context.store, app, policy);
    const number = nextPolicyVersionNumber(latest?.version);
    const created = await context.store.createPolicy({
      app,
      number,
      source,
      locale: policy.locale,
      root,
      content,
      categories: policy.categories,
      declarations: (await snapshotDeclarations(policy)).toSorted((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      ),
      ownSection: CONSENTEDGE_SECTION_VERSION,
      tier: comparison.tier,
      comparedWith,
      comparison: storedComparison(comparison),
      createdAt: at,
    });
    if (!created) {
      if (attempt >= MAX_ATTEMPTS) throw new Error("Could not number the policy version");
      continue;
    }
    const row = await context.store.getPolicy(app, number);
    if (!row) throw new Error("The policy version was not stored");
    try {
      await enqueueNotification(
        context.queue,
        { type: "policy.pending", app, number, root, tier: comparison.tier },
        origin,
      );
    } catch {
      // The version is stored and shows in the dashboard.
    }
    return { status: "created", version: row.version };
  }
}
