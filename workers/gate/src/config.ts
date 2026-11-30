/**
 * The middleware's configuration: variables only (see wrangler.jsonc). Nothing about a site is
 * in the code.
 */
import {
  consentValidityMs,
  CSP_MODES,
  DEFAULT_CONSENT_VALIDITY,
  isAppSlug,
  type CspMode,
} from "@consentedge/schema";

/** Where the policy of the site comes from. */
export const POLICY_SOURCES = ["served", "authored"] as const;
/** `served`: an app with the SDK serves it. `authored`: it is written in core's dashboard. */
export type PolicySource = (typeof POLICY_SOURCES)[number];

/** The configuration of one request: the variables, resolved against the request's URL. */
export interface Config {
  /** The slug of the app or site. */
  app: string;
  /** Core's base URL, without a final slash. */
  coreUrl: string;
  /** Core's origin: the audience of the gate token. */
  coreOrigin: string;
  /** The origin requests are forwarded to; `null` for the origin behind the Worker's route. */
  origin: string | null;
  /** The site's public origin: the issuer of what the middleware signs. */
  siteOrigin: string;
  /** True on an `https:` site: cookies get the `__Host-` prefix and `Secure`. */
  secure: boolean;
  policySource: PolicySource;
  cspMode: CspMode;
  /** How long a consent lasts, in milliseconds. */
  validityMs: number;
  /** Where the permanent link to the privacy portal points. */
  portalUrl: string;
  /** How long cached documents are used before a background refresh, in milliseconds. */
  cacheMs: number;
}

/** The variables the configuration is read from. */
export type ConfigVariables = Pick<
  Env,
  | "APP"
  | "CORE_URL"
  | "ORIGIN"
  | "SITE_ORIGIN"
  | "POLICY_SOURCE"
  | "CSP_MODE"
  | "CONSENT_VALIDITY"
  | "PORTAL_URL"
  | "CACHE_SECONDS"
>;

/** A configuration, or the name of the variable that is wrong. */
export type ConfigResult = { ok: true; config: Config } | { ok: false; variable: string };

function httpOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function baseUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (url.search !== "" || url.hash !== "") return undefined;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

/**
 * Reads the configuration. `requestUrl` supplies the site's origin when `SITE_ORIGIN` is empty.
 * A missing or malformed variable is an error that names the variable, never its value.
 */
export function readConfig(env: ConfigVariables, requestUrl: URL): ConfigResult {
  const fail = (variable: string): ConfigResult => ({ ok: false, variable });
  if (!isAppSlug(env.APP)) return fail("APP");
  const coreUrl = baseUrl(env.CORE_URL ?? "");
  if (coreUrl === undefined) return fail("CORE_URL");
  const origin = env.ORIGIN ? httpOrigin(env.ORIGIN) : null;
  if (origin === undefined) return fail("ORIGIN");
  const siteOrigin = env.SITE_ORIGIN ? httpOrigin(env.SITE_ORIGIN) : requestUrl.origin;
  if (siteOrigin === undefined) return fail("SITE_ORIGIN");
  const policySource = (env.POLICY_SOURCE || "served") as PolicySource;
  if (!POLICY_SOURCES.includes(policySource)) return fail("POLICY_SOURCE");
  const cspMode = (env.CSP_MODE || "report-only") as CspMode;
  if (!CSP_MODES.includes(cspMode)) return fail("CSP_MODE");
  let validityMs: number;
  try {
    validityMs = consentValidityMs(env.CONSENT_VALIDITY || DEFAULT_CONSENT_VALIDITY);
  } catch {
    return fail("CONSENT_VALIDITY");
  }
  if (validityMs <= 0) return fail("CONSENT_VALIDITY");
  const portalUrl = env.PORTAL_URL ? baseUrl(env.PORTAL_URL) : coreUrl;
  if (portalUrl === undefined) return fail("PORTAL_URL");
  const cacheSeconds = Number(env.CACHE_SECONDS || "60");
  if (!Number.isFinite(cacheSeconds) || cacheSeconds < 60) return fail("CACHE_SECONDS");
  return {
    ok: true,
    config: {
      app: env.APP,
      coreUrl,
      coreOrigin: new URL(coreUrl).origin,
      origin,
      siteOrigin,
      secure: siteOrigin.startsWith("https:"),
      policySource,
      cspMode,
      validityMs,
      portalUrl,
      cacheMs: cacheSeconds * 1000,
    },
  };
}
