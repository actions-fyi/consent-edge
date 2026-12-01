/**
 * The consent state of a party as core answers it (protocol §7, "Consent state"): computed from
 * the party's events against the policy version in force, with the site's two periods.
 */
import { computeConsentState, grantExpiry } from "@consentedge/schema";
import type { ConsentState, GrantExpiry, StoredEvent } from "@consentedge/schema";
import type { AppRecord, EventStore, PolicyRow, PolicyStore } from "../store/index.ts";

/**
 * The current time with the two periods of the app's site: the validity of a consent and the
 * ask-again lead (protocol §7, "Validity and asking again").
 */
export function expiryOf(
  app: Pick<AppRecord, "validity" | "askAgainLead">,
  now: number,
): GrantExpiry {
  return grantExpiry({ validity: app.validity, askAgainLead: app.askAgainLead }, now);
}

/** A party's state with what it was computed from. */
export interface PartyState {
  state: ConsentState;
  events: StoredEvent[];
  /** The version in force; null when none is. */
  inForce: PolicyRow | null;
}

/**
 * Reads the events of a party of the app and computes its consent state. The skew window of
 * grant state is the protocol's default, so that core, the middleware and the app compute the
 * same state from the same records.
 */
export async function partyState(
  store: EventStore & PolicyStore,
  app: AppRecord,
  subject: string,
  now: number,
): Promise<PartyState> {
  const [events, inForce] = await Promise.all([
    store.subjectEvents(app.id, subject),
    store.policyInForce(app.id),
  ]);
  const state = await computeConsentState({
    subject,
    events,
    version: inForce?.version ?? null,
    expiry: expiryOf(app, now),
  });
  return { state, events, inForce };
}
