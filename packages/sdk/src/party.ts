/**
 * The party of a request: from the middleware's consent header and the app's own session
 * (protocol §12, "Identity", "The consent header").
 */
import {
  AuthError,
  CONSENT_HEADER,
  fetchJwks,
  formatSubject,
  GATE_WELL_KNOWN,
  gpcSignal,
  JwksSchema,
  MAX_TOKEN_LIFETIME_SEC,
  resolveJurisdiction,
  signIdentityAssertion,
  subjectKind,
  verifyConsentToken,
  zonePath,
  type ConsentTokenClaims,
  type Jurisdiction,
  type Jwks,
  type SubjectId,
} from "@consentedge/schema";
import * as v from "valibot";
import { getMeta, META, setMeta } from "./db/meta.ts";
import { ConfigurationError } from "./errors.ts";
import type { Instance } from "./instance.ts";
import type { SessionIdentity } from "./options.ts";
import type { Party, Scope } from "./scope.ts";
import { REFETCH_AFTER_MS, type CachedJwks } from "./verify.ts";

const KEY = "gate_jwks";
const ATTEMPT_KEY = "gate_jwks_attempt";

function subjectOf(inst: Instance, kind: "person" | "organisation", id: string): SubjectId {
  try {
    return formatSubject({ kind, app: inst.app, id });
  } catch {
    // The ID is the app's; it is not repeated.
    throw new ConfigurationError(
      `The session names a ${kind} whose ID is not an opaque ID (protocol §2)`,
    );
  }
}

/** The party a session names: the organisation if the person acts for one, else the person. */
export function partyOfSession(
  inst: Instance,
  session: SessionIdentity,
): Party & { actor: SubjectId } {
  const actor = subjectOf(inst, "person", session.user);
  if (session.organisation === undefined) {
    return {
      subject: actor,
      actor,
      authority: [...(session.authority ?? (["consent.manage", "data.request"] as const))],
    };
  }
  return {
    subject: subjectOf(inst, "organisation", session.organisation),
    actor,
    authority: [...(session.authority ?? [])],
  };
}

/** The identity assertion for a session (protocol §10): valid for five minutes. */
export async function assertionFor(inst: Instance, session: SessionIdentity): Promise<string> {
  const party = partyOfSession(inst, session);
  const { signer } = await inst.signing();
  const iat = Math.floor(inst.now() / 1000);
  return signIdentityAssertion(
    {
      iss: inst.app,
      aud: inst.siteOrigin,
      sub: party.actor,
      sbj: party.subject,
      auth: [...party.authority],
      iat,
      exp: iat + MAX_TOKEN_LIFETIME_SEC,
    },
    signer,
  );
}

function staticKeys(inst: Instance): Jwks | undefined {
  const { gateKeys } = inst.options;
  if (gateKeys === undefined) return undefined;
  const parsed = v.safeParse(
    JwksSchema,
    typeof gateKeys === "string" ? JSON.parse(gateKeys) : gateKeys,
  );
  if (!parsed.success) throw new ConfigurationError("gateKeys is not a key set");
  return parsed.output;
}

async function fetchGateKeys(inst: Instance): Promise<CachedJwks> {
  const fetchFn = inst.options.gateFetch ?? ((input, init) => fetch(input, init));
  const jwks = await fetchJwks(`${inst.siteOrigin}${GATE_WELL_KNOWN.jwks}`, (url, init) =>
    fetchFn(url, { ...init, redirect: "manual" }),
  );
  const cached: CachedJwks = { fetchedAt: inst.now(), jwks };
  inst.cache.set(KEY, cached);
  await inst.ready();
  await setMeta(inst, META.gateJwks, JSON.stringify(cached));
  return cached;
}

async function cachedGateKeys(inst: Instance): Promise<CachedJwks | undefined> {
  const inMemory = inst.cache.get(KEY) as CachedJwks | undefined;
  if (inMemory) return inMemory;
  await inst.ready();
  const stored = await getMeta(inst, META.gateJwks);
  if (stored === undefined) return undefined;
  const parsed = JSON.parse(stored) as CachedJwks;
  inst.cache.set(KEY, parsed);
  return parsed;
}

/**
 * Verifies the consent header of a request against the middleware's keys (protocol §12): issuer
 * (the site), audience (this app), type and times. `null` when the request has none, or when it
 * does not verify: a request that did not come through the middleware is treated as one without
 * consent state, and the failure is reported through `onError`.
 *
 * The keys come from the `gateKeys` option, or from the site, cached in the instance and in D1.
 * They are fetched when none are cached, and once more, at most once a minute, when a token does
 * not verify against the cached ones (the middleware may have rotated its key).
 */
export async function verifyConsentHeader(
  inst: Instance,
  request: Request,
): Promise<ConsentTokenClaims | null> {
  const token = request.headers.get(CONSENT_HEADER);
  if (token === null || token === "") return null;
  const options = { issuer: inst.siteOrigin, audience: inst.app, now: inst.now() };
  try {
    const fixed = staticKeys(inst);
    if (fixed) return await verifyConsentToken(token, fixed, options);
    let cached = await cachedGateKeys(inst);
    const fetchedNow = cached === undefined;
    cached ??= await fetchGateKeys(inst);
    try {
      return await verifyConsentToken(token, cached.jwks, options);
    } catch (error) {
      const keyProblem =
        error instanceof AuthError &&
        (error.code === "unknown_key" || error.code === "bad_signature");
      const lastAttempt = (inst.cache.get(ATTEMPT_KEY) as number | undefined) ?? cached.fetchedAt;
      if (!keyProblem || fetchedNow || inst.now() - lastAttempt < REFETCH_AFTER_MS) throw error;
      inst.cache.set(ATTEMPT_KEY, inst.now());
      return await verifyConsentToken(token, (await fetchGateKeys(inst)).jwks, options);
    }
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    inst.report("consent_header", error);
    return null;
  }
}

/** The jurisdiction of a code a record or a queue message keeps (`US-CA`, `DE`), or unknown. */
export function jurisdictionOfCode(code: string | null | undefined): Jurisdiction {
  if (!code) return resolveJurisdiction({});
  return resolveJurisdiction({ country: code.slice(0, 2), region: code.length > 2 ? code : null });
}

function locationOf(request: Request): { country?: string | null; region?: string | null } {
  const cf = (request as { cf?: { country?: unknown; regionCode?: unknown } }).cf;
  return {
    country: typeof cf?.country === "string" ? cf.country : null,
    region: typeof cf?.regionCode === "string" ? cf.regionCode : null,
  };
}

/** A scope without a party: for queue batches, scheduled runs and as the base of others. */
export function baseScope(
  inst: Instance,
  waitUntil: (promise: Promise<unknown>) => void,
  request?: Request,
): Scope {
  return {
    inst,
    waitUntil,
    request,
    party: null,
    token: null,
    jurisdiction: resolveJurisdiction({}),
    gpc: false,
    decisions: new Map(),
    processed: new Set(),
    identity: { changed: false, session: null },
  };
}

/**
 * Opens the scope of a request: sets the party once, from the consent header and the app's
 * session.
 *
 * - With a session, the party is the one the session names. If the middleware named another
 *   party, or none, the session is news to it: the response will carry the identity assertion.
 * - Without a session, the party is the anonymous visitor the middleware named, or nobody. If
 *   the middleware named a signed-in party, the response says that nobody is signed in.
 * - The middleware's consent state is used only for the party it names. For any other party the
 *   SDK decides from the app's own records.
 * - Without a consent header the jurisdiction comes from Cloudflare's location data of the
 *   request, like the middleware's.
 */
export async function openRequestScope(
  inst: Instance,
  request: Request,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Scope> {
  const token = await verifyConsentHeader(inst, request);
  const session = await inst.options.session(request);
  const named = token?.sub ?? null;
  let party: Party | null;
  let changed: boolean;
  if (session) {
    party = partyOfSession(inst, session);
    changed = named !== party.subject;
  } else {
    const visitor = named !== null && subjectKind(named) === "device";
    party = visitor && named !== null ? { subject: named, authority: [] } : null;
    changed = named !== null && !visitor;
  }
  return {
    ...baseScope(inst, waitUntil, request),
    path: zonePath(new URL(request.url).pathname),
    party,
    token,
    jurisdiction: token?.jur ?? resolveJurisdiction(locationOf(request)),
    gpc: token?.gpc ?? gpcSignal(request.headers),
    identity: { changed, session },
  };
}

/**
 * A scope for another party inside the current one: for a queue message or background work.
 * What it processes counts for the scope around it.
 */
export function partyScope(
  parent: Scope,
  party: Party | null,
  jurisdiction: Jurisdiction,
  gpc: boolean,
): Scope {
  return {
    ...baseScope(parent.inst, parent.waitUntil),
    party,
    jurisdiction,
    gpc,
    processed: parent.processed,
  };
}
