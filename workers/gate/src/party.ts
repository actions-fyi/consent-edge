/**
 * Who a request is for (protocol §12, "Identity", "The visitor cookie"): the party the app
 * asserts, or the anonymous visitor of the visitor cookie, or nobody; and the party's consent
 * state, from signed cookies, without a call to core.
 */
import {
  APP_WELL_KNOWN,
  AuthError,
  buildPath,
  ConsentStateSchema,
  IDENTITY_NONE,
  IdentityResponseSchema,
  mayConsent,
  partyClearCookie,
  partySetCookie,
  refreshConsentState,
  ROUTES,
  signPartyCookie,
  signVisitorCookie,
  subjectKind,
  verifyIdentityAssertion,
  verifyPartyCookie,
  verifyVisitorCookie,
  visitorSetCookie,
  type AuthorityScope,
  type ConsentState,
  type IdentityAssertionClaims,
  type SubjectId,
  type SubjectKind,
} from "@consentedge/schema";
import * as v from "valibot";
import { cacheKey } from "./cache.ts";
import {
  cookieValue,
  formatCookies,
  identityClearCookie,
  identitySetCookie,
  ownCookieNames,
  type RequestCookie,
} from "./cookies.ts";
import { callCore, CoreError } from "./core-client.ts";
import { errorCode, log } from "./log.ts";
import { fetchFromOrigin } from "./origin.ts";
import type { Runtime } from "./runtime.ts";
import { appKeys, refreshAppKeys } from "./sources.ts";

/** How old the state of a signed-in party may be before it is fetched from core again. */
export const PARTY_REFRESH_MS = 5 * 60 * 1000;

/** The party of a request. */
export interface Party {
  subject: SubjectId;
  kind: SubjectKind;
  /**
   * The party's consent state, read for expiry. `null` for a signed-in party whose state the
   * middleware does not hold yet: it is fetched after the response, and until then the party is
   * entitled to nothing optional and is not asked.
   */
  state: ConsentState | null;
  /** The person acting, for a signed-in party. An anonymous visitor has none. */
  actor?: SubjectId;
  /** What the actor may do for the party, as the app asserts. */
  authority?: AuthorityScope[];
  /** False for a member who is not an authorised representative. */
  mayConsent: boolean;
}

/** An anonymous visitor with a valid visitor cookie. */
export interface Visitor {
  subject: SubjectId;
  state: ConsentState;
}

/** What {@link resolveIdentity} found. */
export interface Identity {
  /** The party; `null` when the request names nobody and carries no visitor cookie. */
  party: Party | null;
  /** The visitor cookie's visitor, also when a signed-in party takes precedence. */
  visitor: Visitor | null;
  assertion: IdentityAssertionClaims | null;
  /** `Set-Cookie` values the response must carry. */
  setCookies: string[];
}

function expiry(runtime: Runtime): { now: number; validityMs: number } {
  return { now: runtime.now, validityMs: runtime.config.validityMs };
}

function stateKey(runtime: Runtime, subject: SubjectId): string {
  return cacheKey(runtime, `state:${subject}`);
}

const StoredStateSchema = v.object({ state: ConsentStateSchema, at: v.number() });

/**
 * A consent state for a cookie: grants that read `none` are left out, because a declaration
 * that is not named reads `none` anyway, and a cookie holds 4096 bytes at most.
 */
export function compactState(state: ConsentState): ConsentState {
  const grants = Object.fromEntries(
    Object.entries(state.grants).filter(([, grant]) => grant.state !== "none"),
  );
  return { ...state, grants };
}

/** The `Set-Cookie` value that stores a visitor's state, signed with the current key. */
export async function visitorCookie(runtime: Runtime, state: ConsentState): Promise<string> {
  const token = await signVisitorCookie(compactState(state), {
    ...runtime.keys.signer,
    issuer: runtime.config.siteOrigin,
    now: runtime.now,
  });
  return visitorSetCookie(token, { secure: runtime.config.secure });
}

/** The `Set-Cookie` value that stores a signed-in party's state. */
export async function partyCookie(runtime: Runtime, state: ConsentState): Promise<string> {
  const token = await signPartyCookie(compactState(state), {
    ...runtime.keys.signer,
    issuer: runtime.config.siteOrigin,
    now: runtime.now,
  });
  return partySetCookie(token, { secure: runtime.config.secure });
}

/** Keeps a signed-in party's state for the requests that follow, as known at `runtime.now`. */
export async function storePartyState(runtime: Runtime, state: ConsentState): Promise<void> {
  await runtime.env.CACHE.put(
    stateKey(runtime, state.subject),
    JSON.stringify({ state, at: runtime.now }),
    { expirationTtl: 30 * 24 * 60 * 60 },
  );
}

async function storedPartyState(
  runtime: Runtime,
  subject: SubjectId,
): Promise<v.InferOutput<typeof StoredStateSchema> | undefined> {
  const parsed = v.safeParse(
    StoredStateSchema,
    await runtime.env.CACHE.get(stateKey(runtime, subject), "json"),
  );
  return parsed.success && parsed.output.state.subject === subject ? parsed.output : undefined;
}

/**
 * Fetches a signed-in party's state from core and keeps it (protocol §12: "the middleware
 * renews it from core after responses"). A state the middleware holds that is ahead of core's,
 * because core has not received the party's latest record yet, is kept.
 */
export async function renewPartyState(runtime: Runtime, subject: SubjectId): Promise<void> {
  const response = await callCore(
    runtime,
    "GET",
    buildPath(ROUTES.consentState, { app: runtime.config.app, subject }),
  );
  if (!response.ok) throw new CoreError(response.status);
  const state = v.parse(ConsentStateSchema, await response.json());
  if (state.subject !== subject) return;
  const held = await storedPartyState(runtime, subject);
  if (held && held.state.consentVersion > state.consentVersion) return;
  await storePartyState(runtime, state);
}

async function readVisitor(
  runtime: Runtime,
  cookies: readonly RequestCookie[],
  setCookies: string[],
): Promise<Visitor | null> {
  const token = cookieValue(cookies, ownCookieNames(runtime.config.secure).visitor);
  if (!token) return null;
  try {
    const { claims, kid } = await verifyVisitorCookie(token, runtime.keys.jwks, {
      issuer: runtime.config.siteOrigin,
      now: runtime.now,
    });
    // Signed with a retired key: signed again with the current one on the same response.
    if (kid !== runtime.keys.kid) setCookies.push(await visitorCookie(runtime, claims.st));
    return { subject: claims.sub, state: refreshConsentState(claims.st, expiry(runtime)) };
  } catch {
    // A cookie that does not verify is ignored: the visitor is new.
    return null;
  }
}

async function verifyAssertion(
  runtime: Runtime,
  token: string,
): Promise<IdentityAssertionClaims | null> {
  try {
    return await verifyIdentityAssertion(token, await appKeys(runtime), {
      issuer: runtime.config.app,
      now: runtime.now,
    });
  } catch (error) {
    if (error instanceof AuthError && error.code === "unknown_key") refreshAppKeys(runtime);
    return null;
  }
}

function assertionCookie(
  runtime: Runtime,
  token: string,
  claims: IdentityAssertionClaims,
): string {
  return identitySetCookie(
    token,
    runtime.config.secure,
    claims.exp - Math.floor(runtime.now / 1000),
  );
}

async function askApp(
  runtime: Runtime,
  forwardable: readonly RequestCookie[],
  setCookies: string[],
): Promise<IdentityAssertionClaims | null> {
  // Without cookies the app has nothing to tell a party by.
  if (forwardable.length === 0) return null;
  try {
    const response = await fetchFromOrigin(runtime, APP_WELL_KNOWN.identity, {
      accept: "application/json",
      cookie: formatCookies(forwardable),
    });
    if (!response.ok) return null;
    const { assertion } = v.parse(IdentityResponseSchema, await response.json());
    const claims = assertion === null ? null : await verifyAssertion(runtime, assertion);
    setCookies.push(
      claims && assertion !== null
        ? assertionCookie(runtime, assertion, claims)
        : identitySetCookie(IDENTITY_NONE, runtime.config.secure),
    );
    return claims;
  } catch (error) {
    log("identity_unavailable", { code: errorCode(error) });
    return null;
  }
}

async function partyState(
  runtime: Runtime,
  cookies: readonly RequestCookie[],
  subject: SubjectId,
  setCookies: string[],
): Promise<ConsentState | null> {
  const token = cookieValue(cookies, ownCookieNames(runtime.config.secure).party);
  let fromCookie: { state: ConsentState; at: number } | undefined;
  if (token) {
    try {
      const { claims } = await verifyPartyCookie(token, runtime.keys.jwks, {
        issuer: runtime.config.siteOrigin,
        now: runtime.now,
      });
      if (claims.sub === subject) fromCookie = { state: claims.st, at: claims.iat * 1000 };
    } catch {
      // Ignored: the state is read from the cache below.
    }
  }
  if (fromCookie && runtime.now - fromCookie.at < PARTY_REFRESH_MS) {
    return refreshConsentState(fromCookie.state, expiry(runtime));
  }
  const stored = await storedPartyState(runtime, subject);
  const storedIsFresh = stored !== undefined && runtime.now - stored.at < PARTY_REFRESH_MS;
  if (!storedIsFresh) {
    runtime.waitUntil(
      renewPartyState(runtime, subject).catch((error: unknown) => {
        log("party_state_unavailable", { code: errorCode(error) });
      }),
    );
  }
  const newest =
    stored && (!fromCookie || stored.state.consentVersion >= fromCookie.state.consentVersion)
      ? stored.state
      : fromCookie?.state;
  if (!newest) return null;
  // The cookie is written again only with a state that was just read from core, so that an old
  // state is never made to look fresh.
  if (storedIsFresh) setCookies.push(await partyCookie(runtime, newest));
  return refreshConsentState(newest, expiry(runtime));
}

/**
 * Establishes the party of a request.
 *
 * 1. The visitor cookie, verified against the middleware's own key set.
 * 2. On a site with the SDK: the identity assertion kept in the identity cookie. If the
 *    middleware holds no valid one, it asks the app's identity path, forwarding `forwardable`:
 *    the request's cookies an anonymous party may send. The answer is kept in the identity
 *    cookie, also when it is "nobody", so the app is asked once in five minutes at most.
 * 3. With an assertion the party is the one it names, and its state comes from the party cookie
 *    or the cache. Otherwise the party is the visitor, or nobody.
 */
export async function resolveIdentity(
  runtime: Runtime,
  cookies: readonly RequestCookie[],
  forwardable: readonly RequestCookie[],
  options: { ask?: boolean } = {},
): Promise<Identity> {
  const setCookies: string[] = [];
  const names = ownCookieNames(runtime.config.secure);
  const visitor = await readVisitor(runtime, cookies, setCookies);

  let assertion: IdentityAssertionClaims | null = null;
  if (runtime.config.policySource === "served") {
    const kept = cookieValue(cookies, names.identity);
    if (kept !== undefined && kept !== "" && kept !== IDENTITY_NONE) {
      assertion = await verifyAssertion(runtime, kept);
    }
    if (assertion === null && kept !== IDENTITY_NONE && options.ask !== false) {
      assertion = await askApp(runtime, forwardable, setCookies);
    }
  }

  if (!assertion) {
    // Nobody is signed in: the state of the party that was is not kept in the browser.
    if (cookieValue(cookies, names.party) !== undefined) {
      setCookies.push(partyClearCookie({ secure: runtime.config.secure }));
    }
    const party: Party | null = visitor
      ? { subject: visitor.subject, kind: "device", state: visitor.state, mayConsent: true }
      : null;
    return { party, visitor, assertion: null, setCookies };
  }

  const subject = assertion.sbj;
  const party: Party = {
    subject,
    kind: subjectKind(subject) ?? "person",
    state: await partyState(runtime, cookies, subject, setCookies),
    actor: assertion.sub,
    authority: [...assertion.auth],
    mayConsent: mayConsent(assertion),
  };
  return { party, visitor, assertion, setCookies };
}

/**
 * Reads the `Consentedge-Identity` header of a response of the app (protocol §12) and returns
 * the `Set-Cookie` values that keep it: the assertion, or "nobody". A value that does not verify
 * removes the identity cookie, so the app is asked on the next request.
 */
export async function identityFromResponse(
  runtime: Runtime,
  header: string | null,
  current: Identity,
): Promise<string[]> {
  if (header === null || runtime.config.policySource !== "served") return [];
  const { secure } = runtime.config;
  const value = header.trim();
  if (value === IDENTITY_NONE) {
    return [
      identitySetCookie(IDENTITY_NONE, secure),
      ...(current.assertion ? [partyClearCookie({ secure })] : []),
    ];
  }
  const claims = await verifyAssertion(runtime, value);
  if (!claims) return [identityClearCookie(secure)];
  if (claims.sbj !== current.assertion?.sbj) {
    // Somebody signed in. Their state is fetched now, so the next page view has it.
    runtime.waitUntil(
      renewPartyState(runtime, claims.sbj).catch((error: unknown) => {
        log("party_state_unavailable", { code: errorCode(error) });
      }),
    );
  }
  return [
    assertionCookie(runtime, value, claims),
    ...(current.assertion && claims.sbj !== current.assertion.sbj
      ? [partyClearCookie({ secure })]
      : []),
  ];
}
