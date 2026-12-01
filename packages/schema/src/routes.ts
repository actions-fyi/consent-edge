/**
 * The routes: every endpoint of the protocol, shared by core and its clients (protocol §11).
 * Paths use `:name` parameters, as Hono does.
 */

/** One endpoint. */
export interface Route {
  readonly method: "GET" | "POST";
  readonly path: string;
}

/** Endpoints core implements. */
export const ROUTES = {
  /** Submit a batch of events that need no proof. Idempotent by event ID (protocol §9). */
  events: { method: "POST", path: "/v1/events" },
  /** Root and the 256 bucket digests (protocol §9). */
  syncRoot: { method: "GET", path: "/v1/sync/root" },
  /** Subjects and digests in one bucket; `:n` is 0 to 255 (protocol §9). */
  syncBucket: { method: "GET", path: "/v1/sync/buckets/:n" },
  /** All events of one subject (protocol §9). */
  subjectEvents: { method: "GET", path: "/v1/subjects/:subject/events" },
  /** The middleware reports the `PRIVACY.md` it read from the app (protocol §6). */
  policyObserved: { method: "POST", path: "/v1/apps/:app/policy/observed" },
  /** The policy version in force, with its text and the variable values (protocol §6). */
  policyInForce: { method: "GET", path: "/v1/apps/:app/policy" },
  /** The settings of the app's site, for the middleware (protocol §11, "Site settings"). */
  siteSettings: { method: "GET", path: "/v1/apps/:app/settings" },
  /** Every policy version of the app, newest first, without texts (protocol §6). */
  policyVersions: { method: "GET", path: "/v1/apps/:app/policy/versions" },
  /** One policy version with its text; `:number` is its number (protocol §6). */
  policyVersion: { method: "GET", path: "/v1/apps/:app/policy/versions/:number" },
  /** An administrator writes the policy of a site without the SDK (protocol §6). */
  policyAuthored: { method: "POST", path: "/v1/apps/:app/policy/authored" },
  /** The privacy contact approves a version, with the variable values (protocol §6). */
  policyApprove: { method: "POST", path: "/v1/apps/:app/policy/versions/:number/approve" },
  /** The privacy contact rejects a version (protocol §6). */
  policyReject: { method: "POST", path: "/v1/apps/:app/policy/versions/:number/reject" },
  /** Record a consent with its proof and the middleware's receipt (protocol §7). */
  consents: { method: "POST", path: "/v1/apps/:app/consents" },
  /** The proof of one consent record; `:id` is the record's ID (protocol §7). */
  consentProof: { method: "GET", path: "/v1/apps/:app/consents/:id/proof" },
  /** The consent state of one party (protocol §7). */
  consentState: { method: "GET", path: "/v1/apps/:app/subjects/:subject/consent" },
  /** Merge an anonymous visitor into an account, or learn what to ask first (protocol §7). */
  merges: { method: "POST", path: "/v1/apps/:app/merges" },
  /** The middleware reports findings (protocol §12). */
  findings: { method: "POST", path: "/v1/apps/:app/findings" },
  /** The middleware reports drift it saw at run time (protocol §12). */
  drift: { method: "POST", path: "/v1/apps/:app/drift" },
  /** The middleware forwards Content-Security-Policy reports (protocol §12). */
  cspReports: { method: "POST", path: "/v1/apps/:app/csp-reports" },
  /**
   * The app reports the status of a data-subject request it works on; `:id` is core's request ID
   * (protocol §11). Core also asks the app (`GET /requests/{id}`), so a lost report is caught up.
   */
  requestStatus: { method: "POST", path: "/v1/requests/:id/status" },
  /**
   * The app sends the manual deletion steps a withdrawal or an erasure leaves. Idempotent by
   * task ID (protocol §7, "Holdings and deletion").
   */
  deletionTasks: { method: "POST", path: "/v1/apps/:app/deletion-tasks" },
  /** The deletion tasks of the app, for the privacy contact and for the app (protocol §7). */
  deletionTaskList: { method: "GET", path: "/v1/apps/:app/deletion-tasks" },
  /** The privacy contact marks a deletion task done; `:id` is the task's ID (protocol §7). */
  deletionTaskDone: { method: "POST", path: "/v1/apps/:app/deletion-tasks/:id/done" },
  /**
   * A Worker reports how many records it holds for retry (protocol §11, "Waiting records").
   */
  waiting: { method: "POST", path: "/v1/apps/:app/waiting" },
  /** Core's public keys (protocol §1). */
  jwks: { method: "GET", path: "/.well-known/jwks.json" },
} as const satisfies Record<string, Route>;

/** Endpoints the app implements, under the base URL it declares (protocol §11). */
export const APP_ROUTES = {
  /** Start an export for a subject. Returns a request ID. */
  export: { method: "POST", path: "/export" },
  /** Erase a subject's data, or the data of one declaration. */
  erase: { method: "POST", path: "/erase" },
  /** Status, and a download link for exports. */
  request: { method: "GET", path: "/requests/:id" },
  /**
   * Receives the webhooks `sync.poke`, `policy.in_force`, `request.created` and
   * `deletion_task.done`.
   */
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
