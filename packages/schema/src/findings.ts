/**
 * Findings: what the middleware saw that the declarations do not allow, and the browser reports
 * they come from (protocol §12, "Findings").
 */
import * as v from "valibot";
import { normalizeHost } from "./patterns.ts";
import { DeclarationIdListSchema, DeclarationIdSchema } from "./identifiers.ts";
import { TimestampSchema } from "./time.ts";

/** What a finding is about. */
export const FINDING_KINDS = ["cookie", "storage", "script", "host"] as const;
/** One of {@link FINDING_KINDS}. */
export type FindingKind = (typeof FINDING_KINDS)[number];

/** How the middleware came to see it. */
export const FINDING_SOURCES = [
  /** A `Set-Cookie` header of the app's response. */
  "set_cookie",
  /** A cookie in a request from the browser. */
  "request_cookie",
  /** A write to `document.cookie` the page script intercepted. */
  "document_cookie",
  /** A write to local storage the page script intercepted. */
  "local_storage",
  /** A script tag in the app's HTML. */
  "html",
  /** A Content-Security-Policy report from the browser. */
  "csp",
] as const;
/** One of {@link FINDING_SOURCES}. */
export type FindingSource = (typeof FINDING_SOURCES)[number];

const HOST = v.pipe(
  v.string(),
  v.maxLength(253),
  v.check((value) => normalizeHost(value) === value, "Expected a lowercase host name"),
);

/** Valibot schema for a path without query and fragment, at most 2048 characters. */
export const PathSchema = v.pipe(
  v.string(),
  v.maxLength(2048),
  v.regex(/^\/[^?#\s]*$/, "Expected a path without query and fragment"),
);

/**
 * Valibot schema for a finding (protocol §12): a cookie, a storage key, a script or a host that
 * no declaration the party is entitled to allows. It carries what a lookup in a catalogue of
 * declaration templates needs: the kind, the name or pattern, the host, and where it was seen.
 * It names no party, no value of a cookie and no query string.
 */
export const FindingSchema = v.strictObject({
  kind: v.picklist(FINDING_KINDS),
  /**
   * `unknown`: no declaration covers it. `blocked`: declarations cover it, but the party was
   * entitled to none of them. `outside_zone`: a declaration the party is entitled to covers it,
   * but it was written or loaded on a path outside that declaration's zones.
   */
  decision: v.picklist(["unknown", "blocked", "outside_zone"]),
  /**
   * The name: of the cookie or of the storage key; for a script the path of its URL. Absent for
   * a host, and for a script of which only the host is known.
   */
  name: v.exactOptional(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
  /** The pattern of the declaration that covers it, for `blocked` and `outside_zone`. */
  pattern: v.exactOptional(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
  /** The declaration of that pattern. */
  declaration: v.exactOptional(DeclarationIdSchema),
  /**
   * The host: of the script or of the connection; for a cookie the host of the `Domain`
   * attribute if it has one. Absent for the page's own host.
   */
  host: v.exactOptional(HOST),
  /** Where it was seen. */
  where: v.strictObject({
    /** The route pattern of the page or endpoint if the route map has it, otherwise its path. */
    path: PathSchema,
    source: v.picklist(FINDING_SOURCES),
    /** For `csp`: the directive that was violated, e.g. `script-src-elem`. */
    directive: v.exactOptional(v.pipe(v.string(), v.regex(/^[a-z-]{1,64}$/))),
  }),
  /** How often it was seen since the last report. */
  count: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  seenAt: TimestampSchema,
});
/** A finding. */
export type Finding = v.InferOutput<typeof FindingSchema>;

/** The key under which findings are the same thing seen again: everything but count and time. */
export function findingKey(finding: Omit<Finding, "count" | "seenAt">): string {
  const { where } = finding;
  return [
    finding.kind,
    finding.decision,
    finding.name ?? "",
    finding.host ?? "",
    finding.declaration ?? "",
    where.source,
    where.directive ?? "",
    where.path,
  ].join("\n");
}

/** What the middleware keeps of one Content-Security-Policy report. */
export const CspViolationSchema = v.strictObject({
  /** The directive that was violated, e.g. `script-src-elem` or `connect-src`. */
  directive: v.pipe(v.string(), v.regex(/^[a-z-]{1,64}$/)),
  /** The host that was blocked; absent when the blocked resource has none (`inline`, `eval`, `data`). */
  host: v.exactOptional(HOST),
  /** The path of the blocked URL, without query. Only for scripts. */
  path: v.exactOptional(PathSchema),
  /** What was blocked when it has no host: the keyword or scheme the browser reported. */
  keyword: v.exactOptional(v.pipe(v.string(), v.regex(/^[a-z-]{1,32}$/))),
  /** The path of the page, without query. */
  page: PathSchema,
  /** True when the policy was enforced, false when it only reported. */
  enforced: v.boolean(),
});
/** A normalised Content-Security-Policy report. */
export type CspViolation = v.InferOutput<typeof CspViolationSchema>;

/** The media types browsers send reports with. */
export const CSP_REPORT_CONTENT_TYPES = [
  "application/csp-report",
  "application/reports+json",
] as const;

/** Longest report body the middleware reads, in bytes. */
export const MAX_CSP_REPORT_LENGTH = 65_536;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function pathOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    const path = new URL(url).pathname;
    return v.is(PathSchema, path) ? path : undefined;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function violation(body: Record<string, unknown>): CspViolation | undefined {
  const directive = (
    text(body["effectiveDirective"]) ??
    text(body["effective-directive"]) ??
    text(body["violated-directive"]) ??
    ""
  ).split(" ")[0];
  const page = pathOf(text(body["documentURL"]) ?? text(body["document-uri"]));
  const blocked = text(body["blockedURL"]) ?? text(body["blocked-uri"]);
  if (directive === undefined || !/^[a-z-]{1,64}$/.test(directive) || page === undefined) {
    return undefined;
  }
  const enforced = (text(body["disposition"]) ?? "enforce") === "enforce";
  const base = { directive, page, enforced };
  if (blocked === undefined) return base;
  let url: URL | undefined;
  try {
    url = new URL(blocked);
  } catch {
    url = undefined;
  }
  if (
    url &&
    (url.protocol === "https:" || url.protocol === "http:" || url.protocol.startsWith("ws"))
  ) {
    const host = normalizeHost(url.hostname);
    if (host === undefined) return base;
    const path = directive.startsWith("script-src") ? pathOf(blocked) : undefined;
    return { ...base, host, ...(path === undefined ? {} : { path }) };
  }
  const keyword = (url ? url.protocol.slice(0, -1) : blocked).toLowerCase();
  return /^[a-z-]{1,32}$/.test(keyword) ? { ...base, keyword } : base;
}

/**
 * Reads the body of a Content-Security-Policy report (protocol §12, "Report intake") in either
 * form browsers send: `application/csp-report` (`{ "csp-report": { … } }`) or
 * `application/reports+json` (a list of reports of type `csp-violation`). Returns the normalised
 * violations; anything else is skipped. Only the directive, the blocked host, the path of a
 * blocked script and the path of the page are kept: no query string, no referrer, no script
 * sample.
 */
export function parseCspReport(body: unknown): CspViolation[] {
  const reports = Array.isArray(body)
    ? body
        .map((entry) => record(entry))
        .filter((entry) => entry?.["type"] === "csp-violation")
        .map((entry) => record(entry?.["body"]))
    : [record(record(body)?.["csp-report"])];
  return reports.flatMap((report) => {
    const parsed = report ? violation(report) : undefined;
    return parsed ? [parsed] : [];
  });
}

/**
 * The finding a violation gives (protocol §12): of kind `script` for a `script-src` directive,
 * of kind `host` otherwise. `undefined` for a violation without a host: an inline script or a
 * `data:` URL names nothing to declare. `decision` and the declaration come from `hostDecision`
 * or `scriptDecision`; pass them when the host is covered by a declaration.
 */
export function cspFinding(
  input: CspViolation,
  seenAt: string,
  covered?: { declaration: string; pattern: string },
): Finding | undefined {
  if (input.host === undefined) return undefined;
  const script = input.directive.startsWith("script-src");
  return {
    kind: script ? "script" : "host",
    decision: covered ? "blocked" : "unknown",
    ...(script && input.path !== undefined ? { name: input.path } : {}),
    ...(covered ? { pattern: covered.pattern, declaration: covered.declaration } : {}),
    host: input.host,
    where: { path: input.page, source: "csp", directive: input.directive },
    count: 1,
    seenAt,
  };
}

/** What kind of drift the middleware saw at run time. */
export const DRIFT_KINDS = [
  /** The response names a declaration the route map does not list for the route. */
  "processed_unmapped",
  /** The response names a declaration the party was not entitled to. */
  "processed_not_entitled",
  /** The route map has no entry for the request. */
  "route_unmapped",
  /** The route can reach a declaration no approved policy version offers. */
  "declaration_not_offered",
  /** The response has no header of processed declarations. */
  "processed_missing",
  /** The header of processed declarations has entries that are not declaration IDs. */
  "processed_invalid",
  /** The app serves no usable route map, so no request is validated before it is forwarded. */
  "route_map_missing",
  /** The response names a declaration whose zones do not cover the request's path. */
  "processed_outside_zone",
  /** The route can reach a declaration whose zones do not cover the route (`routeZoneIssues`). */
  "route_outside_zone",
] as const;
/** One of {@link DRIFT_KINDS}. */
export type DriftKind = (typeof DRIFT_KINDS)[number];

/**
 * Valibot schema for a drift report (protocol §12, "Verification"): a mismatch between what the
 * app did and what its route map and the policy in force say.
 */
export const DriftReportSchema = v.strictObject({
  kind: v.picklist(DRIFT_KINDS),
  method: v.pipe(v.string(), v.regex(/^[A-Z]{1,16}$/)),
  /** The route pattern if the route map has the route, otherwise the path. */
  path: PathSchema,
  /** The declarations concerned, sorted. */
  declarations: DeclarationIdListSchema,
  /** The number of the policy version in force; `null` when none is. */
  policyVersion: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  count: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  seenAt: TimestampSchema,
});
/** A drift report. */
export type DriftReport = v.InferOutput<typeof DriftReportSchema>;
