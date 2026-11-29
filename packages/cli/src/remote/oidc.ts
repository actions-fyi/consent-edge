/**
 * The token the CLI presents to core (protocol §9, "CI to core": a GitHub Actions OIDC token).
 */
import { UnavailableError } from "../errors.ts";
import { REQUEST_TIMEOUT_MS } from "./core.ts";

/** Environment variables the CLI reads to authenticate. */
export const TOKEN_ENV = {
  /** A ready token, for local testing. Takes precedence over the GitHub Actions variables. */
  token: "CONSENTEDGE_TOKEN",
  /** Set by GitHub Actions in jobs with `permissions: id-token: write`. */
  requestUrl: "ACTIONS_ID_TOKEN_REQUEST_URL",
  /** The bearer token for the request URL. */
  requestToken: "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
} as const;

/** Where a token may come from. */
export interface TokenSources {
  /** The value of `--token`. */
  flag?: string | undefined;
  env: Readonly<Record<string, string | undefined>>;
  /** The audience to request: core's base URL. */
  audience: string;
  fetch: typeof fetch;
}

/** The audience the CLI asks GitHub for: core's base URL without a trailing slash. */
export function oidcAudience(core: string): string {
  return core.replace(/\/+$/, "");
}

/** True when the job can request a GitHub Actions OIDC token. */
export function canRequestOidcToken(env: Readonly<Record<string, string | undefined>>): boolean {
  return Boolean(env[TOKEN_ENV.requestUrl] && env[TOKEN_ENV.requestToken]);
}

/** Requests an OIDC token for `audience` from the GitHub Actions runner. */
export async function requestOidcToken(sources: TokenSources): Promise<string> {
  const requestUrl = sources.env[TOKEN_ENV.requestUrl];
  const requestToken = sources.env[TOKEN_ENV.requestToken];
  if (!requestUrl || !requestToken) {
    throw new UnavailableError(
      `No token. In GitHub Actions the job needs "permissions: id-token: write"; elsewhere pass --token or set ${TOKEN_ENV.token}`,
    );
  }
  let value: unknown;
  try {
    const url = new URL(requestUrl);
    url.searchParams.set("audience", sources.audience);
    const response = await sources.fetch(url, {
      headers: { authorization: `Bearer ${requestToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    value = ((await response.json()) as { value?: unknown } | null)?.value;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UnavailableError(`GitHub did not issue an OIDC token: ${detail}`);
  }
  if (typeof value !== "string" || value === "") {
    throw new UnavailableError("GitHub did not issue an OIDC token: the answer has no value");
  }
  return value;
}

/**
 * The token to present: `--token`, else `CONSENTEDGE_TOKEN`, else a GitHub Actions OIDC token
 * requested for the audience. Returns `undefined` when `optional` and none can be had.
 */
export async function resolveToken(
  sources: TokenSources,
  optional = false,
): Promise<string | undefined> {
  const given = sources.flag ?? sources.env[TOKEN_ENV.token];
  if (given) return given;
  if (optional && !canRequestOidcToken(sources.env)) return undefined;
  return requestOidcToken(sources);
}
