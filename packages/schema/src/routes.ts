/**
 * The route map: every endpoint of the protocol, shared by core and its clients (protocol §7, §8,
 * §10). Paths use `:name` parameters, as Hono does.
 */

/** One endpoint. */
export interface Route {
  readonly method: "GET" | "POST";
  readonly path: string;
}

/** Endpoints core implements. */
export const ROUTES = {
  /** Submit a batch of events. Idempotent by event ID (protocol §7). */
  events: { method: "POST", path: "/v1/events" },
  /** Root and the 256 bucket digests (protocol §7). */
  syncRoot: { method: "GET", path: "/v1/sync/root" },
  /** Subjects and digests in one bucket; `:n` is 0 to 255 (protocol §7). */
  syncBucket: { method: "GET", path: "/v1/sync/buckets/:n" },
  /** All events of one subject (protocol §7). */
  subjectEvents: { method: "GET", path: "/v1/subjects/:subject/events" },
  /** Current decisions and pending prompts for a subject; query `subject`, `org` (protocol §8). */
  entitlements: { method: "GET", path: "/v1/entitlements" },
  /** The same as a signed token (protocol §8). */
  entitlementsToken: { method: "GET", path: "/v1/entitlements/token" },
  /** Submit a manifest with its sections (protocol §10). */
  manifestSubmit: { method: "POST", path: "/v1/apps/:app/manifests" },
  /** The published manifest and its hash (protocol §10). */
  manifestCurrent: { method: "GET", path: "/v1/apps/:app/manifests/current" },
  /**
   * The manifest a new submission is compared with (protocol §4): the one approved to come into
   * force last, otherwise the published one. `check` reads it, so that the CLI and core judge a
   * change against the same base.
   */
  manifestBase: { method: "GET", path: "/v1/apps/:app/manifests/base" },
  /** Approval by the privacy contact (protocol §10). */
  policyVersionApprove: { method: "POST", path: "/v1/policy-versions/:id/approve" },
  /**
   * The policy versions in force for the app: one per document, locale and region. An app reads
   * it during sync to catch up on a `policy.published` webhook it missed (protocol §10).
   */
  policyVersions: { method: "GET", path: "/v1/apps/:app/policy-versions" },
  /**
   * The app reports the status of a data-subject request it works on; `:id` is core's request ID
   * (protocol §10). Core also asks the app (`GET /requests/{id}`), so a lost report is caught up.
   */
  requestStatus: { method: "POST", path: "/v1/requests/:id/status" },
  /** Core's public keys (protocol §1). */
  jwks: { method: "GET", path: "/.well-known/jwks.json" },
} as const satisfies Record<string, Route>;

/** Endpoints the app implements, under the base URL it declares (protocol §10). */
export const APP_ROUTES = {
  /** Start an export for a subject. Returns a request ID. */
  export: { method: "POST", path: "/export" },
  /** Erase a subject's data, or the data of one purpose. */
  erase: { method: "POST", path: "/erase" },
  /** Status, and a download link for exports. */
  request: { method: "GET", path: "/requests/:id" },
  /** Receives the webhooks `sync.poke`, `policy.published` and `request.created`. */
  webhook: { method: "POST", path: "/webhooks" },
  /** The app's public keys (protocol §1). */
  jwks: { method: "GET", path: "/.well-known/jwks.json" },
} as const satisfies Record<string, Route>;

type ParamNames<Path extends string> = Path extends `${string}:${infer Name}/${infer Rest}`
  ? Name | ParamNames<Rest>
  : Path extends `${string}:${infer Name}`
    ? Name
    : never;

/** The parameters a route's path needs. */
export type RouteParams<R extends Route> = { [Name in ParamNames<R["path"]>]: string | number };

/**
 * Fills a route's path parameters, percent-encoding each value, and appends the query if given.
 * `buildPath(ROUTES.subjectEvents, { subject: "person:example/8841" })` is
 * `/v1/subjects/person%3Aexample%2F8841/events`. Throws a `TypeError` if a parameter is missing.
 */
export function buildPath<R extends Route>(
  route: R,
  ...args: ParamNames<R["path"]> extends never
    ? [params?: Record<string, never>, query?: Record<string, string | undefined>]
    : [params: RouteParams<R>, query?: Record<string, string | undefined>]
): string {
  const [params, query] = args as unknown as [
    params?: Record<string, string | number>,
    query?: Record<string, string | undefined>,
  ];
  let path = route.path.replace(/:([A-Za-z]+)/g, (_match, name: string) => {
    const value = params?.[name];
    if (value === undefined) throw new TypeError(`Missing path parameter: ${name}`);
    return encodeURIComponent(String(value));
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) search.set(key, value);
  }
  const queryString = search.toString();
  if (queryString) path += `?${queryString}`;
  return path;
}
