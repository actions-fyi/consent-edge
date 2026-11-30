/**
 * The response path (protocol §12): the app's contract headers are read and removed, the
 * processed declarations are compared with the route map, `Set-Cookie` is filtered, and an HTML
 * page gets its Content-Security-Policy, the page script and the permanent links.
 */
import {
  compareProcessed,
  computeCsp,
  CONSENT_HEADER,
  cookieDecision,
  GATE_WELL_KNOWN,
  IDENTITY_HEADER,
  NOT_OFFERED_WARNING,
  OWN_COOKIE_PATTERNS,
  parseProcessed,
  PROCESSED_HEADER,
  withdrawalScope,
  type DeclarationId,
} from "@consentedge/schema";
import { expireCookie, isGateCookie, parseSetCookie } from "./cookies.ts";
import type { RouteDecision } from "./decide.ts";
import { rewriteHtml, type PageScriptConfig } from "./html.ts";
import { newNonce } from "./pages/layout.ts";
import { escapeHtml } from "./pages/markdown.ts";
import { identityFromResponse } from "./party.ts";
import { flushReports, noteDrift, noteFinding } from "./reports.ts";
import type { Session } from "./session.ts";

function withdrawnDeclarations(session: Session): DeclarationId[] {
  const grants = session.identity.party?.state?.grants ?? {};
  return Object.entries(grants)
    .filter(([, grant]) => grant.state === "withdrawn")
    .map(([id]) => id);
}

const unique = (values: string[]): string[] => [...new Set(values)].toSorted();

/** The configuration of the page script for a session (see page/gate.ts). */
export function pageScriptConfig(session: Session, where: string): PageScriptConfig {
  const { declarations, entitled } = session.decisions;
  const allowed = declarations.filter((declaration) => entitled.includes(declaration.id));
  const scope = withdrawalScope({
    declarations,
    withdrawn: withdrawnDeclarations(session),
    entitled,
  });
  return {
    a: [
      unique([...OWN_COOKIE_PATTERNS, ...allowed.flatMap((declaration) => declaration.cookies)]),
      unique(allowed.flatMap((declaration) => declaration.storage)),
    ],
    x: [scope.patterns.cookies, scope.patterns.storage],
    r: GATE_WELL_KNOWN.report,
    p: where,
  };
}

/** The `Set-Cookie` values that expire the request's cookies a withdrawal covers. */
export function withdrawalCookies(session: Session): string[] {
  const withdrawn = withdrawnDeclarations(session);
  if (withdrawn.length === 0) return [];
  const scope = withdrawalScope({
    declarations: session.decisions.declarations,
    withdrawn,
    entitled: session.decisions.entitled,
    cookies: session.cookies.map((cookie) => cookie.name),
  });
  return scope.cookies.map(expireCookie);
}

function removesCookie(setCookie: string): boolean {
  return /;\s*max-age\s*=\s*(0|-)/i.test(setCookie);
}

function filterSetCookie(
  session: Session,
  origin: Response,
  headers: Headers,
  where: string,
): void {
  headers.delete("set-cookie");
  const { declarations, entitled } = session.decisions;
  for (const value of origin.headers.getSetCookie()) {
    const parts = parseSetCookie(value);
    // The middleware's three cookies are its own to set.
    if (!parts || isGateCookie(parts.name)) continue;
    const decision = cookieDecision(parts.name, declarations, entitled);
    if (decision.decision === "own" || decision.decision === "allowed" || removesCookie(value)) {
      headers.append("set-cookie", value);
      continue;
    }
    noteFinding({
      kind: "cookie",
      decision: decision.decision,
      name: parts.name,
      ...(decision.pattern === undefined ? {} : { pattern: decision.pattern }),
      ...(decision.declaration === undefined ? {} : { declaration: decision.declaration }),
      ...(parts.domain === undefined ? {} : { host: parts.domain }),
      where: { path: where, source: "set_cookie" },
    });
  }
}

function isDocument(contentType: string): boolean {
  return /^(text\/html|application\/xhtml\+xml|application\/([a-z.+-]+\+)?json)\b/i.test(
    contentType.trim(),
  );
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
  if (!route.route) {
    // The map lists endpoints and pages, not every file of the site.
    if (origin.ok && isDocument(origin.headers.get("content-type") ?? "")) {
      noteDrift({ ...base, kind: "route_unmapped", declarations: [] });
    }
    return;
  }
  const processed = parseProcessed(processedHeader);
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
  );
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
  // A protocol switch is passed on as it is.
  if (origin.status === 101) return origin;

  const headers = new Headers(origin.headers);
  const identityHeader = headers.get(IDENTITY_HEADER);
  const processedHeader = headers.get(PROCESSED_HEADER);
  // The contract headers never reach the browser.
  headers.delete(IDENTITY_HEADER);
  headers.delete(PROCESSED_HEADER);
  headers.delete(CONSENT_HEADER);

  filterSetCookie(session, origin, headers, route.where);
  const cookies = [
    ...extraCookies,
    ...withdrawalCookies(session),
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
    mode: runtime.config.cspMode,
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
      nonce,
      script: pageScriptConfig(session, route.where),
      links: linksHtml(session),
      warning: route.action.action === "warn" ? warningHtml(session) : null,
      onRemoved(script) {
        if (script.decision.decision !== "blocked" && script.decision.decision !== "unknown")
          return;
        noteFinding({
          kind: "script",
          decision: script.decision.decision,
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
