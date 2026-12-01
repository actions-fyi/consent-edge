/**
 * The response path (protocol §12): the app's contract headers are read and removed, the
 * processed declarations are compared with the route map, `Set-Cookie` is filtered, and an HTML
 * page gets its Content-Security-Policy, the page script and the permanent links.
 */
import {
  activeDeclarations,
  compareProcessed,
  computeCsp,
  CONSENT_HEADER,
  cookieDecision,
  GATE_WELL_KNOWN,
  IDENTITY_HEADER,
  expiryScope,
  NOT_OFFERED_WARNING,
  parseProcessed,
  PROCESSED_HEADER,
  removesCookie,
  RESERVED_DECLARATION_ID,
  type DeclarationId,
  type Enforcement,
} from "@consentedge/schema";
import { expireCookie, isGateCookie, parseSetCookie, removalCookie } from "./cookies.ts";
import type { RouteDecision } from "./decide.ts";
import { rewriteHtml, type PageScriptConfig } from "./html.ts";
import { newNonce } from "./pages/layout.ts";
import { escapeHtml } from "./pages/markdown.ts";
import { identityFromResponse } from "./party.ts";
import { flushReports, noteDrift, noteFinding, type FindingInput } from "./reports.ts";
import type { Session } from "./session.ts";

const unique = (values: string[]): string[] => [...new Set(values)].toSorted();

/**
 * The decision of a finding (protocol §12, "Findings"): what is refused and reported. `own` and
 * `allowed` are no findings.
 */
export function findingDecision(decision: Enforcement): FindingInput["decision"] | undefined {
  const kind = decision.decision;
  return kind === "blocked" || kind === "unknown" || kind === "outside_zone" ? kind : undefined;
}

/**
 * The configuration of the page script for a session (see page/gate.ts). The middleware's own
 * cookies are in no list: no script writes them.
 */
export function pageScriptConfig(session: Session, where: string): PageScriptConfig {
  const { declarations, entitled, elsewhere } = session.decisions;
  // Allowed is what is entitled on this path: a declaration with zones allows nothing outside
  // them. Removed is only what the party is entitled to nowhere: leaving a zone expires nothing.
  const allowed = declarations.filter(
    (declaration) =>
      entitled.includes(declaration.id) && declaration.id !== RESERVED_DECLARATION_ID,
  );
  const scope = expiryScope({ declarations, entitled: elsewhere });
  return {
    a: [
      unique(allowed.flatMap((declaration) => declaration.cookies)),
      unique(allowed.flatMap((declaration) => declaration.storage)),
    ],
    x: [scope.patterns.cookies, scope.patterns.storage],
    r: GATE_WELL_KNOWN.report,
    p: where,
    l: session.url.pathname,
  };
}

/**
 * The `Set-Cookie` values that expire the request's cookies the party is not entitled to
 * (protocol §12, "Expiry"). `entitled` are the declarations the party is entitled to anywhere on
 * the site, so that leaving a zone expires nothing. It defaults to the session's; a path that
 * has just changed the party's state passes the entitlements that follow from the new state.
 */
export function expiryCookies(
  session: Session,
  entitled: readonly DeclarationId[] = session.decisions.elsewhere,
): string[] {
  const scope = expiryScope({
    declarations: session.decisions.declarations,
    entitled,
    cookies: session.cookies.map((cookie) => cookie.name),
  });
  const where = { host: session.url.hostname, path: session.url.pathname };
  return scope.cookies.flatMap((name) => expireCookie(name, where));
}

/**
 * The response headers of the app as they may leave: without the contract headers, and with
 * `Set-Cookie` decided name by name. Returns what the two contract headers said.
 */
function filterHeaders(
  session: Session,
  origin: Response,
  where: string,
): { headers: Headers; identity: string | null; processed: string | null } {
  const headers = new Headers(origin.headers);
  const identity = headers.get(IDENTITY_HEADER);
  const processed = headers.get(PROCESSED_HEADER);
  // The contract headers never reach the browser.
  headers.delete(IDENTITY_HEADER);
  headers.delete(PROCESSED_HEADER);
  headers.delete(CONSENT_HEADER);
  filterSetCookie(session, origin, headers, where);
  return { headers, identity, processed };
}

function filterSetCookie(
  session: Session,
  origin: Response,
  headers: Headers,
  where: string,
): void {
  headers.delete("set-cookie");
  const { declarations, entitled, elsewhere } = session.decisions;
  for (const value of origin.headers.getSetCookie()) {
    const parts = parseSetCookie(value);
    // The middleware's three cookies are its own to set.
    if (!parts || isGateCookie(parts.name)) continue;
    const decision = cookieDecision(parts.name, declarations, entitled, elsewhere);
    if (decision.decision === "allowed") {
      headers.append("set-cookie", value);
      continue;
    }
    // Removing a cookie is always allowed. The middleware writes the removal itself.
    if (removesCookie(value, session.runtime.now)) {
      headers.append("set-cookie", removalCookie(parts, session.runtime.config.secure));
      continue;
    }
    // A cookie of a declaration with zones that is set outside them is refused and reported.
    const refused = findingDecision(decision);
    if (refused === undefined) continue;
    noteFinding({
      kind: "cookie",
      decision: refused,
      name: parts.name,
      ...(decision.pattern === undefined ? {} : { pattern: decision.pattern }),
      ...(decision.declaration === undefined ? {} : { declaration: decision.declaration }),
      ...(parts.domain === undefined ? {} : { host: parts.domain }),
      where: { path: where, source: "set_cookie" },
    });
  }
}

function verifyProcessed(
  session: Session,
  route: RouteDecision,
  origin: Response,
  processedHeader: string | null,
): void {
  if (session.runtime.config.policySource !== "served") return;
  const method = session.request.method.toUpperCase();
  const policyVersion = session.bundle?.version.number ?? null;
  const base = { method, path: route.where, policyVersion };
  const processed = parseProcessed(processedHeader);
  // What ran on this path although the path is in none of its zones (protocol §12).
  const { declarations } = session.decisions;
  const here = new Set(
    activeDeclarations(declarations, session.decisions.path).map((declaration) => declaration.id),
  );
  const known = new Set(declarations.map((declaration) => declaration.id));
  // A declaration the version in force does not have has no zones to be outside of.
  const active = (processed?.declarations ?? []).filter((id) => here.has(id) || !known.has(id));
  if (processed && processed.invalid > 0) {
    noteDrift({ ...base, kind: "processed_invalid", declarations: processed.declarations });
  }
  if (!route.route) {
    // The map lists what the app's handlers answer. An answer without the header did not come
    // from one of them: it is a file of the site, or one of the SDK's own endpoints.
    if (!processed) return;
    if (origin.ok) {
      noteDrift({ ...base, kind: "route_unmapped", declarations: processed.declarations });
    }
    // Nothing was validated before forwarding, so what was processed is held against the
    // party's entitlements here.
    const { notEntitled, outsideZone } = compareProcessed(
      processed.declarations,
      processed.declarations,
      session.decisions.entitled,
      active,
    );
    if (notEntitled.length > 0) {
      noteDrift({ ...base, kind: "processed_not_entitled", declarations: notEntitled });
    }
    if (outsideZone.length > 0) {
      noteDrift({ ...base, kind: "processed_outside_zone", declarations: outsideZone });
    }
    return;
  }
  if (!processed) {
    if (origin.status !== 304) {
      noteDrift({ ...base, kind: "processed_missing", declarations: route.reachable });
    }
    return;
  }
  const mismatch = compareProcessed(
    processed.declarations,
    route.reachable,
    session.decisions.entitled,
    active,
  );
  if (mismatch.outsideZone.length > 0) {
    noteDrift({ ...base, kind: "processed_outside_zone", declarations: mismatch.outsideZone });
  }
  if (mismatch.unmapped.length > 0) {
    noteDrift({ ...base, kind: "processed_unmapped", declarations: mismatch.unmapped });
  }
  if (mismatch.notEntitled.length > 0) {
    noteDrift({ ...base, kind: "processed_not_entitled", declarations: mismatch.notEntitled });
  }
}

function linksHtml(session: Session): string {
  const { texts } = session;
  // Plain markup with one inline style, so that it needs nothing from the page it is added to.
  return `<footer data-consentedge="links" role="contentinfo" aria-label="${escapeHtml(texts.linksLabel)}" style="margin:2rem 0 1rem;padding:0 1rem;text-align:center;font:0.875rem/1.5 system-ui,sans-serif"><a href="${GATE_WELL_KNOWN.policy}">${escapeHtml(texts.policyLink)}</a> &middot; <a href="${escapeHtml(session.runtime.config.portalUrl)}" rel="noopener">${escapeHtml(texts.portal)}</a></footer>`;
}

function warningHtml(session: Session): string {
  return `<div data-consentedge="warning" role="status" style="margin:0;padding:0.75rem 1rem;font:1rem/1.5 system-ui,sans-serif;background:#fff4ce;color:#3b2f00;border-bottom:1px solid #d9c36a">${escapeHtml(NOT_OFFERED_WARNING[session.language])}</div>`;
}

/** Passes a response on and says when its body has gone out, or the browser has gone. */
function afterBody(response: Response): { response: Response; done: Promise<void> } {
  if (!response.body) return { response, done: Promise.resolve() };
  const { promise: done, resolve: finish } = Promise.withResolvers<void>();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  void response.body.pipeTo(writable).then(finish, finish);
  return { response: new Response(readable, response), done };
}

/**
 * Makes the response to the browser from the app's response. `extraCookies` are `Set-Cookie`
 * values the request path decided on, such as a visitor cookie signed again.
 */
export async function finishResponse(
  session: Session,
  route: RouteDecision,
  origin: Response,
  extraCookies: readonly string[],
): Promise<Response> {
  const { runtime, decisions } = session;
  const filtered = filterHeaders(session, origin, route.where);
  const { headers } = filtered;
  const identityHeader = filtered.identity;
  const processedHeader = filtered.processed;
  // A protocol switch is passed on with its headers filtered like any other response.
  if (origin.status === 101) {
    runtime.waitUntil(flushReports(runtime.env, runtime.now));
    return new Response(null, { status: 101, headers, webSocket: origin.webSocket });
  }
  const cookies = [
    ...extraCookies,
    ...expiryCookies(session),
    ...(await identityFromResponse(runtime, identityHeader, session.identity)),
  ];
  for (const cookie of cookies) headers.append("set-cookie", cookie);

  verifyProcessed(session, route, origin, processedHeader);

  const location = headers.get("location");
  if (location !== null && runtime.config.origin && location.startsWith(runtime.config.origin)) {
    headers.set(
      "location",
      runtime.config.siteOrigin + location.slice(runtime.config.origin.length),
    );
  }

  const flush = (): Promise<void> => flushReports(runtime.env, runtime.now);
  const contentType = headers.get("content-type") ?? "";
  const isHtml = /^(text\/html|application\/xhtml\+xml)\b/i.test(contentType.trim());
  const hasBody =
    origin.body !== null &&
    session.request.method.toUpperCase() !== "HEAD" &&
    origin.status !== 304;
  if (!isHtml || !hasBody) {
    runtime.waitUntil(flush());
    return new Response(origin.body, {
      status: origin.status,
      statusText: origin.statusText,
      headers,
    });
  }

  const nonce = newNonce();
  const csp = computeCsp({
    declarations: decisions.declarations,
    entitled: decisions.entitled,
    mode: runtime.site.cspMode,
    reportUri: GATE_WELL_KNOWN.cspReport,
    nonce,
  });
  for (const [name, value] of csp.headers) headers.append(name, value);
  // The page is made for this party and this moment: it is not stored or revalidated.
  headers.delete("content-length");
  headers.delete("etag");
  headers.delete("last-modified");
  if (!/\bno-store\b/i.test(headers.get("cache-control") ?? "")) {
    headers.set("cache-control", "private, no-cache");
  }
  const rewritten = rewriteHtml(
    new Response(origin.body, { status: origin.status, statusText: origin.statusText, headers }),
    {
      pageUrl: `${runtime.config.siteOrigin}${session.url.pathname}`,
      declarations: decisions.declarations,
      entitled: decisions.entitled,
      elsewhere: decisions.elsewhere,
      nonce,
      script: pageScriptConfig(session, route.where),
      links: linksHtml(session),
      warning: route.action.action === "warn" ? warningHtml(session) : null,
      onRemoved(script) {
        const refused = findingDecision(script.decision);
        if (refused === undefined) return;
        noteFinding({
          kind: "script",
          decision: refused,
          ...(script.path === undefined ? {} : { name: script.path }),
          ...(script.decision.pattern === undefined ? {} : { pattern: script.decision.pattern }),
          ...(script.decision.declaration === undefined
            ? {}
            : { declaration: script.decision.declaration }),
          ...(script.host === undefined ? {} : { host: script.host }),
          where: { path: route.where, source: "html" },
        });
      },
    },
  );
  // Findings of the page are known only when its last byte has passed.
  const { response, done } = afterBody(rewritten);
  runtime.waitUntil(done.then(flush));
  return response;
}
