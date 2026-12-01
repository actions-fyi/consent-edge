/**
 * The request the app receives (protocol §12): without the cookies the party may not send, and
 * with the signed consent state header.
 */
import {
  APP_WELL_KNOWN,
  CONSENT_HEADER,
  IDENTITY_HEADER,
  PROCESSED_HEADER,
  signConsentToken,
  type ConsentState,
} from "@consentedge/schema";
import { formatCookies, isGateCookie, parseCookies } from "./cookies.ts";
import { decide, splitCookies, type RouteDecision } from "./decide.ts";
import { originUrl } from "./origin.ts";
import { compactState } from "./party.ts";
import { noteFinding } from "./reports.ts";
import type { Runtime } from "./runtime.ts";
import type { Session } from "./session.ts";
import { policyInForce } from "./sources.ts";

/** Lifetime of a consent token, in seconds: the time one request takes, with room. */
const CONSENT_TOKEN_SECONDS = 120;

async function consentToken(session: Session): Promise<string | undefined> {
  const { runtime, decisions } = session;
  const party = session.identity.party;
  // A request that names nobody and carries no visitor cookie has no party to state.
  if (!party) return undefined;
  const state: ConsentState = party.state ?? {
    subject: party.subject,
    policyVersion: session.bundle?.version.number ?? null,
    consentVersion: 0,
    answered: null,
    presented: [],
    grants: {},
  };
  const iat = Math.floor(runtime.now / 1000);
  return signConsentToken(
    {
      iss: runtime.config.siteOrigin,
      aud: runtime.config.app,
      sub: party.subject,
      st: compactState(state),
      jur: decisions.jurisdiction,
      ent: decisions.entitled,
      gpc: decisions.gpc,
      iat,
      exp: iat + CONSENT_TOKEN_SECONDS,
    },
    runtime.keys.signer,
  );
}

/** Builds the request to the app and sends it. Redirects of the app are passed on, not followed. */
export async function forward(session: Session, route: RouteDecision): Promise<Response> {
  const { runtime, request, url, decisions } = session;
  const headers = new Headers(request.headers);
  // A value a client sent never reaches the app.
  headers.delete(CONSENT_HEADER);

  const { kept, removed } = splitCookies(
    session.cookies,
    decisions.declarations,
    decisions.entitled,
    decisions.elsewhere,
  );
  for (const { cookie, decision } of removed) {
    if (decision.decision !== "blocked" && decision.decision !== "unknown") continue;
    noteFinding({
      kind: "cookie",
      decision: decision.decision,
      ...(cookie.name === "" ? {} : { name: cookie.name }),
      ...(decision.pattern === undefined ? {} : { pattern: decision.pattern }),
      ...(decision.declaration === undefined ? {} : { declaration: decision.declaration }),
      where: { path: route.where, source: "request_cookie" },
    });
  }
  // The middleware's three cookies are between it and the browser; the app gets the header.
  const cookies = kept.filter((cookie) => !isGateCookie(cookie.name));
  if (cookies.length > 0) headers.set("cookie", formatCookies(cookies));
  else headers.delete("cookie");

  const token = await consentToken(session);
  if (token !== undefined) headers.set(CONSENT_HEADER, token);

  if (runtime.config.origin) {
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return fetch(originUrl(runtime, `${url.pathname}${url.search}`), {
    method: request.method,
    headers,
    redirect: "manual",
    ...(hasBody ? { body: request.body } : {}),
  });
}

/**
 * Passes one of the documents the app serves for the middleware on to a client (protocol §12,
 * "Cookies and storage"). The documents are public: the request goes without cookies, except
 * for the identity path, which gets the cookies an anonymous party may send. The answer leaves
 * without any `Set-Cookie` and without the contract headers.
 */
export async function passThrough(runtime: Runtime, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete(CONSENT_HEADER);
  headers.delete("cookie");
  if (url.pathname === APP_WELL_KNOWN.identity) {
    const anonymous = decide(
      request,
      await policyInForce(runtime),
      null,
      runtime.site.rules,
      url.pathname,
    );
    const { kept } = splitCookies(
      parseCookies(request.headers.get("cookie")),
      anonymous.declarations,
      anonymous.entitled,
      anonymous.elsewhere,
    );
    const cookies = kept.filter((cookie) => !isGateCookie(cookie.name));
    if (cookies.length > 0) headers.set("cookie", formatCookies(cookies));
  }
  const origin = await fetch(originUrl(runtime, `${url.pathname}${url.search}`), {
    method: request.method,
    headers,
    redirect: "manual",
  });
  const out = new Headers(origin.headers);
  for (const name of ["set-cookie", IDENTITY_HEADER, PROCESSED_HEADER, CONSENT_HEADER]) {
    out.delete(name);
  }
  return new Response(origin.body, {
    status: origin.status,
    statusText: origin.statusText,
    headers: out,
  });
}
