/**
 * What an app does with the party of the current request: change who is signed in, act for
 * another party, record a withdrawal, open the privacy portal, run the SDK's maintenance.
 */
import {
  jurisdictionCode,
  MAX_TOKEN_LIFETIME_SEC,
  parseEvent,
  recordRefusal,
  signIdentityToken,
  subjectKind,
  toTimestamp,
  unknownJurisdiction,
  withEventId,
  type EventInput,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import { forgetDecisions } from "./decide.ts";
import { processDeletions } from "./deletions.ts";
import { ConsentedgeError, RecordRefusedError } from "./errors.ts";
import { runMaintenance, type MaintenanceRun } from "./maintenance.ts";
import type { SessionIdentity } from "./options.ts";
import { flushOutbox } from "./outbox.ts";
import { jurisdictionOfCode, partyOfSession, partyScope } from "./party.ts";
import type { DeclarationId } from "./register.ts";
import { currentScope, runInScope, type Party } from "./scope.ts";
import { applyEvents } from "./state/events.ts";
import { inForce } from "./state/policy.ts";

/**
 * Tells the SDK that the app's session changed in this request: somebody signed in, switched the
 * organisation they act for, or signed out (`null`). The rest of the request runs for the new
 * party, decided from the app's own records, and the response carries the identity assertion
 * (or `none`) for the middleware.
 */
export function identify(session: SessionIdentity | null): void {
  const scope = currentScope();
  scope.party = session ? partyOfSession(scope.inst, session) : null;
  scope.identity = { changed: true, session };
  forgetDecisions(scope);
}

/**
 * The party of the current request, or `null`: its subject ID, the actor and the authority.
 * With the `identity` option the request then counts as processing that declaration.
 */
export function currentParty(): Readonly<Party> | null {
  const scope = currentScope();
  // The IDs are data of the declaration the app keeps identities under: using them is
  // processing it, and the response says so.
  const { identity } = scope.inst.options;
  if (identity !== undefined && scope.party !== null) scope.processed.add(identity);
  return scope.party;
}

/**
 * Runs `fn` for another party: a user named by the app's opaque ID (a session), or a subject ID
 * as records name it. For background work about a user who makes no request, such as a scheduled
 * job. Decisions inside are made from the app's own records, for the place given with `region`
 * (`DE`, `US-CA`) or, without it, for an unknown place, which gets the strictest rule.
 */
export function asParty<R>(
  party: SessionIdentity | SubjectId,
  fn: () => R,
  options: { region?: string } = {},
): R {
  const scope = currentScope();
  const next: Party =
    typeof party === "string"
      ? { subject: party, authority: [] }
      : partyOfSession(scope.inst, party);
  if (subjectKind(next.subject) === undefined) {
    throw new ConsentedgeError("asParty takes a session or a subject ID");
  }
  const jurisdiction =
    options.region === undefined ? unknownJurisdiction() : jurisdictionOfCode(options.region);
  return runInScope(partyScope(scope, next, jurisdiction, false), fn);
}

/**
 * Records that the current party withdraws its consent to declarations (protocol §7). The
 * withdrawal takes effect at once, in this request and in every later one; it is sent to core
 * and the data labelled with the declarations is deleted after the response.
 *
 * Throws a `RecordRefusedError` when there is no party, when the person acting may not withdraw
 * for the party (`consent.manage`), or when a declaration is not one the party can withdraw
 * (unknown, required, or of another owner).
 */
export async function withdraw(declarations: readonly DeclarationId[]): Promise<StoredEvent> {
  const scope = currentScope();
  const { inst, party } = scope;
  if (!party) throw new RecordRefusedError("no_party", "Nobody is there to withdraw");
  const device = subjectKind(party.subject) === "device";
  if (!device && (!party.actor || !party.authority.includes("consent.manage"))) {
    throw new RecordRefusedError(
      "missing_authority",
      "The person acting may not withdraw for this party",
    );
  }
  const ids = [...new Set<string>(declarations)].toSorted();
  const policy = await inForce(inst);
  const known =
    policy.declarations.length > 0 ? policy.declarations : [...inst.declarations.values()];
  const refusal = recordRefusal(
    {
      type: "withdrawn",
      origin: "app",
      subject: party.subject,
      actor: party.actor,
      declarations: ids,
    },
    known,
  );
  if (refusal) throw new RecordRefusedError(refusal, "The withdrawal cannot be recorded");
  const region = jurisdictionCode(scope.jurisdiction);
  const input: EventInput = {
    v: 0,
    type: "withdrawn",
    app: inst.app,
    subject: party.subject,
    ...(device ? {} : { actor: party.actor as string, authority: ["consent.manage"] }),
    occurredAt: toTimestamp(inst.now()),
    origin: "app",
    context: { ...(region === undefined ? {} : { region }), gpc: scope.gpc },
    declarations: ids,
  };
  const parsed = parseEvent(input);
  if (!parsed.ok)
    throw new RecordRefusedError("invalid_event", "The withdrawal is not a valid event");
  const event = await withEventId(parsed.event);
  await applyEvents(inst, [event], { outbox: true });
  forgetDecisions(scope);
  scope.waitUntil(
    (async () => {
      try {
        await flushOutbox(inst);
      } catch (error) {
        // The scheduled sync sends it.
        inst.report("sync", error);
      }
      await processDeletions(inst);
    })(),
  );
  return event;
}

/**
 * The URL that opens the privacy portal for the person of the current request: the portal's URL
 * with a fresh identity token in the fragment (`#token=…`), which browsers do not send to
 * servers. The token is valid for five minutes and accepted once (protocol §10).
 */
export async function portalUrl(): Promise<string> {
  const { inst, party } = currentScope();
  if (!party?.actor) throw new ConsentedgeError("Nobody is signed in");
  const { signer } = await inst.signing();
  const iat = Math.floor(inst.now() / 1000);
  const token = await signIdentityToken(
    {
      iss: inst.app,
      aud: inst.coreIssuer,
      sub: party.actor,
      sbj: party.subject,
      // A member without authority may still look: the portal shows, the scopes decide the rest.
      auth: party.authority.length > 0 ? [...party.authority] : ["data.request"],
      iat,
      exp: iat + MAX_TOKEN_LIFETIME_SEC,
      jti: crypto.randomUUID(),
    },
    signer,
  );
  const url = new URL(inst.portalUrl);
  url.hash = `token=${token}`;
  return url.href;
}

/**
 * Runs the SDK's background work now: sync with core, deletions owed after withdrawals, open
 * data-subject requests and the retention sweep. `withConsentedge` does this on every scheduled
 * event unless `maintainOnSchedule` is `false`.
 */
export function maintain(): Promise<MaintenanceRun> {
  return runMaintenance(currentScope().inst);
}
