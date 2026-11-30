/**
 * The entitlement decision for the current party (protocol §8), once per declaration and scope.
 */
import {
  computeConsentState,
  computeGrant,
  entitled,
  gpcRefused,
  subjectKind,
  type ConsentGrant,
  type DeclarationSnapshot,
  type EntitlementDecision,
  type Jurisdiction,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import type { Instance } from "./instance.ts";
import type { Scope } from "./scope.ts";
import { subjectEvents } from "./state/events.ts";
import { inForce, refreshPolicy, type InForce } from "./state/policy.ts";

const POLICY_ATTEMPT_KEY = "policy_attempt";
const POLICY_RETRY_MS = 60_000;

/** The grants of a party from the app's own records, against the declarations in force. */
export async function localGrants(
  inst: Instance,
  subject: SubjectId,
  events: readonly StoredEvent[],
  policy: InForce,
): Promise<Record<string, ConsentGrant>> {
  const state = await computeConsentState({
    subject,
    events,
    version: { number: policy.number ?? 1, declarations: [...policy.declarations] },
    expiry: { now: inst.now(), validityMs: inst.validityMs },
  });
  return state.grants;
}

/** Decides one declaration for one party from the app's own records. */
export async function decideLocally(
  inst: Instance,
  input: {
    declaration: string;
    subject: SubjectId | null;
    events: readonly StoredEvent[];
    jurisdiction: Jurisdiction;
    gpc: boolean;
  },
): Promise<EntitlementDecision> {
  const policy = await inForce(inst);
  const kind = input.subject === null ? undefined : subjectKind(input.subject);
  const grants =
    input.subject === null ? {} : await localGrants(inst, input.subject, input.events, policy);
  return entitled({
    declaration: input.declaration,
    declarations: policy.declarations,
    party: kind === undefined ? null : { kind, grants },
    jurisdiction: input.jurisdiction,
    refused: gpcRefused({
      signal: input.gpc,
      jurisdiction: input.jurisdiction,
      declarations: policy.declarations,
      categories: policy.categories,
      grants,
    }),
  });
}

function localEvents(scope: Scope): Promise<StoredEvent[]> {
  const { party } = scope;
  scope.localEvents ??= party ? subjectEvents(scope.inst, party.subject) : Promise.resolve([]);
  return scope.localEvents;
}

/** While the app has never read a policy version from core, ask for it after the response. */
function wantPolicy(scope: Scope, policy: InForce): void {
  const { inst } = scope;
  if (policy.number !== null) return;
  const last = inst.cache.get(POLICY_ATTEMPT_KEY) as number | undefined;
  if (last !== undefined && inst.now() - last < POLICY_RETRY_MS) return;
  inst.cache.set(POLICY_ATTEMPT_KEY, inst.now());
  scope.waitUntil(
    refreshPolicy(inst).catch((error: unknown) => {
      inst.report("sync", error);
    }),
  );
}

async function compute(scope: Scope, id: string): Promise<EntitlementDecision> {
  const { inst, party, token } = scope;
  const policy = await inForce(inst);
  wantPolicy(scope, policy);
  if (!token || !party || token.sub !== party.subject) {
    return decideLocally(inst, {
      declaration: id,
      subject: party?.subject ?? null,
      events: await localEvents(scope),
      jurisdiction: scope.jurisdiction,
      gpc: scope.gpc,
    });
  }
  // The middleware decided for this party and this request: `ent` is what it is entitled to.
  const declarations: readonly DeclarationSnapshot[] =
    policy.declarations.length > 0
      ? policy.declarations
      : (inst.options.build.declarations as unknown as DeclarationSnapshot[]);
  const declaration = declarations.find((entry) => entry.id === id);
  if (token.ent.includes(id)) {
    if (!declaration?.optional) return { declaration: id, entitled: true, reason: "ok" };
    // A withdrawal recorded in the app takes effect at once, also while the middleware's state
    // is older: the app's own record decides if it is later than the consent the token names.
    // That holds for the declaration and for everything it depends on: without its dependency
    // a declaration is not entitled either.
    const events = await localEvents(scope);
    const reach = [...(inst.reach.get(id) ?? [id])].toSorted();
    for (const each of [id, ...reach.filter((other) => other !== id)]) {
      const local = computeGrant(events, { declaration: each, currentRevision: 0 });
      const since = token.st.grants[each]?.since;
      if (
        local.state === "withdrawn" &&
        local.occurredAt !== undefined &&
        (since === undefined || local.occurredAt >= since)
      ) {
        return {
          declaration: id,
          entitled: false,
          reason: each === id ? "consent_withdrawn" : "dependency_not_entitled",
        };
      }
    }
    return { declaration: id, entitled: true, reason: "ok" };
  }
  // Not entitled. The reason is worked out from the state the token carries.
  const kind = subjectKind(party.subject);
  const decision = entitled({
    declaration: id,
    declarations,
    party: kind === undefined ? null : { kind, grants: token.st.grants },
    jurisdiction: token.jur,
    refused: gpcRefused({
      signal: token.gpc,
      jurisdiction: token.jur,
      declarations,
      categories: policy.categories,
      grants: token.st.grants,
    }),
  });
  // The app's declarations would allow it, the middleware's do not: its version lacks it.
  return decision.entitled
    ? { declaration: id, entitled: false, reason: "declaration_not_offered" }
    : decision;
}

/**
 * Decides whether a declaration may run for the party of the scope now.
 *
 * - For the party the middleware named, the middleware's decision counts: the declaration is
 *   entitled exactly when the consent header lists it, less what the party has withdrawn in the
 *   app since: the declaration itself, or one it depends on.
 * - For any other party, and without a consent header, the decision is made from the app's own
 *   records and the policy version in force as last read from core.
 *
 * Decided once per declaration and scope.
 */
export function decide(scope: Scope, id: string): Promise<EntitlementDecision> {
  let decision = scope.decisions.get(id);
  if (!decision) {
    decision = compute(scope, id);
    scope.decisions.set(id, decision);
  }
  return decision;
}

/** Forgets what the scope decided and read: after the party or its records changed. */
export function forgetDecisions(scope: Scope): void {
  scope.decisions.clear();
  delete scope.localEvents;
}
