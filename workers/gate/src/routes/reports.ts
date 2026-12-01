/**
 * The two report intakes (protocol §12): Content-Security-Policy reports from the browser, and
 * the page script's reports of cookie and storage writes it refused. Both are answered at once;
 * what they hold goes to core in batches after the response.
 */
import {
  cookieDecision,
  MAX_CSP_REPORT_LENGTH,
  normalizeRequestPath,
  parseCspReport,
  PathSchema,
  storageDecision,
  toTimestamp,
} from "@consentedge/schema";
import * as v from "valibot";
import { readBody } from "../http.ts";
import { enqueue } from "../outbox.ts";
import { flushReports, noteFinding, takeCspBudget } from "../reports.ts";
import { findingDecision } from "../response.ts";
import type { Runtime } from "../runtime.ts";
import { fromThisSite, openSession } from "../session.ts";

/** Most violations taken from one report request. */
const MAX_VIOLATIONS = 50;

function accepted(): Response {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

/**
 * Takes a Content-Security-Policy report in either form browsers send. Only the directive, the
 * blocked host, the path of a blocked script and the path of the page are kept (`parseCspReport`).
 * The request's cookies are not looked at: a report names no party.
 */
export async function cspReportRoute(runtime: Runtime, request: Request): Promise<Response> {
  if (request.method !== "POST") return accepted();
  // A browser sends a report for a page of this site from this site. A request that says it
  // comes from elsewhere is not one.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return accepted();
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== runtime.config.siteOrigin) return accepted();
  const text = await readBody(request, MAX_CSP_REPORT_LENGTH);
  if (text === undefined) return accepted();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return accepted();
  }
  // Reports name no party and carry no proof, so anybody can send them. Each isolate passes on
  // a bounded number a minute; core bounds what it keeps (protocol §12, "Report intake").
  const reports = takeCspBudget(parseCspReport(body).slice(0, MAX_VIOLATIONS), runtime.now);
  if (reports.length > 0) {
    runtime.waitUntil(
      enqueue(runtime.env, [{ kind: "csp", reports, receivedAt: toTimestamp(runtime.now) }]),
    );
  }
  return accepted();
}

const names = v.pipe(v.array(v.pipe(v.string(), v.maxLength(512))), v.maxLength(100));

/** Valibot schema for what the page script reports: the page, and the names it refused. */
export const PageReportSchema = v.strictObject({
  /** How the middleware named the page to the script: its route pattern or path. */
  p: v.string(),
  /** The path of the page: the names are decided for it, and so for its zones. */
  l: v.exactOptional(v.pipe(v.string(), v.maxLength(2048))),
  /** Cookie names. */
  c: names,
  /** Local-storage keys. */
  s: names,
});

/**
 * Takes the page script's report. The script sends names only; the decision for each is made
 * here, for the party of the request, and a refused name becomes a finding.
 */
export async function pageReportRoute(runtime: Runtime, request: Request): Promise<Response> {
  if (request.method !== "POST" || !fromThisSite(request, runtime.config.siteOrigin)) {
    return accepted();
  }
  const text = await readBody(request, 32_768);
  let parsed: v.SafeParseResult<typeof PageReportSchema>;
  try {
    parsed = v.safeParse(PageReportSchema, JSON.parse(text ?? ""));
  } catch {
    return accepted();
  }
  if (!parsed.success) return accepted();
  // The names are decided for the page they were refused on. A report without a path that
  // normalises is decided for the site as a whole.
  const session = await openSession(runtime, request, {
    ask: false,
    path: parsed.output.l === undefined ? undefined : normalizeRequestPath(parsed.output.l),
  });
  const { declarations, entitled, elsewhere } = session.decisions;
  const path = v.is(PathSchema, parsed.output.p) ? parsed.output.p : "/";
  const note = (
    kind: "cookie" | "storage",
    name: string,
    decision: ReturnType<typeof cookieDecision>,
  ): void => {
    const refused = findingDecision(decision);
    if (refused === undefined) return;
    noteFinding({
      kind,
      decision: refused,
      ...(name === "" ? {} : { name }),
      ...(decision.pattern === undefined ? {} : { pattern: decision.pattern }),
      ...(decision.declaration === undefined ? {} : { declaration: decision.declaration }),
      where: { path, source: kind === "cookie" ? "document_cookie" : "local_storage" },
    });
  };
  for (const name of parsed.output.c) {
    note("cookie", name, cookieDecision(name, declarations, entitled, elsewhere));
  }
  for (const key of parsed.output.s) {
    note("storage", key, storageDecision(key, declarations, entitled, elsewhere));
  }
  runtime.waitUntil(flushReports(runtime.env, runtime.now));
  return accepted();
}
