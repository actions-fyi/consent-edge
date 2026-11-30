/**
 * The paths the SDK answers itself: the three well-known paths for the middleware (protocol
 * §12), the app's key set, and the endpoints for core (protocol §11).
 */
import {
  APP_ROUTES,
  APP_WELL_KNOWN,
  EraseRequestSchema,
  ExportRequestSchema,
  JWKS_PATH,
  PRIVACY_MD_CONTENT_TYPE,
  problem,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  ROUTE_MAP_CONTENT_TYPE,
  subjectApp,
  subjectKind,
  type IdentityResponse,
  type ProblemCode,
  type RequestAcceptedResponse,
  type RequestKind,
} from "@consentedge/schema";
import * as v from "valibot";
import type { Instance } from "./instance.ts";
import { assertionFor } from "./party.ts";
import { openRequest, processRequest, requestStatus, type IncomingRequest } from "./requests.ts";
import { RequestRejectedError, verifyCoreRequest } from "./verify.ts";
import { handleWebhook } from "./webhook.ts";

const PROTOCOL_HEADERS = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...PROTOCOL_HEADERS, ...headers },
  });
}

/** A problem response (protocol §1). */
export function problemResponse(code: ProblemCode, extensions?: Record<string, unknown>): Response {
  const body = problem(code, extensions ? { extensions } : {});
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: { "content-type": PROBLEM_CONTENT_TYPE, ...PROTOCOL_HEADERS },
  });
}

function parseBody<S extends v.GenericSchema>(schema: S, body: string): v.InferOutput<S> | null {
  try {
    const parsed = v.safeParse(schema, JSON.parse(body));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

async function start(
  inst: Instance,
  kind: RequestKind,
  incoming: IncomingRequest | null,
  defer: (work: Promise<unknown>) => void,
): Promise<Response> {
  if (!incoming) return problemResponse("invalid_request");
  if (subjectKind(incoming.subject) !== "device" && subjectApp(incoming.subject) !== inst.app) {
    return problemResponse("forbidden");
  }
  if ((await openRequest(inst, kind, incoming)) === "conflict") return problemResponse("conflict");
  defer(processRequest(inst, incoming.request));
  return json({ id: incoming.request } satisfies RequestAcceptedResponse, 202);
}

async function jwks(inst: Instance): Promise<Response> {
  const { publicJwk } = await inst.signing();
  return json({ keys: [publicJwk] }, 200, { "cache-control": "public, max-age=300" });
}

async function wellKnown(inst: Instance, request: Request, path: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const { build } = inst.options;
  switch (path) {
    case APP_WELL_KNOWN.privacy:
      return new Response(build.privacy, {
        headers: { "content-type": PRIVACY_MD_CONTENT_TYPE, "cache-control": "no-cache" },
      });
    case APP_WELL_KNOWN.routeMap:
      return new Response(JSON.stringify(build.routes), {
        headers: { "content-type": ROUTE_MAP_CONTENT_TYPE, "cache-control": "no-cache" },
      });
    default: {
      // The identity of the cookies the middleware forwarded (protocol §12, "Identity").
      const session = await inst.options.session(request);
      const body: IdentityResponse = {
        assertion: session ? await assertionFor(inst, session) : null,
      };
      return json(body, 200, { "cache-control": "no-store" });
    }
  }
}

async function forCore(
  inst: Instance,
  request: Request,
  path: string,
  defer: (work: Promise<unknown>) => void,
): Promise<Response | undefined> {
  const requestPrefix = APP_ROUTES.request.path.replace(":id", "");
  const route = `${request.method} ${path}`;
  if (route === `GET ${APP_ROUTES.jwks.path}`) return jwks(inst);
  const signed =
    route === `POST ${APP_ROUTES.export.path}` ||
    route === `POST ${APP_ROUTES.erase.path}` ||
    route === `POST ${APP_ROUTES.webhook.path}` ||
    (request.method === "GET" && path.startsWith(requestPrefix));
  if (!signed) return undefined;
  let body: string;
  try {
    ({ body } = await verifyCoreRequest(inst, request));
  } catch (error) {
    if (error instanceof RequestRejectedError) return problemResponse(error.code);
    throw error;
  }
  switch (route) {
    case `POST ${APP_ROUTES.export.path}`:
      return start(inst, "export", parseBody(ExportRequestSchema, body), defer);
    case `POST ${APP_ROUTES.erase.path}`:
      return start(inst, "erasure", parseBody(EraseRequestSchema, body), defer);
    case `POST ${APP_ROUTES.webhook.path}`: {
      const outcome = await handleWebhook(inst, body, defer);
      if (outcome.status === "invalid") return problemResponse("invalid_request");
      return new Response(null, { status: 204, headers: PROTOCOL_HEADERS });
    }
    default: {
      // Request IDs are plain (`A-Z a-z 0-9 _ -`), so the path segment needs no decoding.
      const status = await requestStatus(inst, path.slice(requestPrefix.length));
      return status ? json(status) : problemResponse("not_found");
    }
  }
}

/**
 * Answers a request to one of the SDK's own paths; `undefined` for every other path, which is
 * the app's.
 *
 * - `/.well-known/consentedge/PRIVACY.md`, `routes.json` and `identity` (protocol §12).
 * - `/.well-known/jwks.json`: the app's public keys, for the middleware and for core.
 * - Under `basePath`: `POST /export`, `POST /erase`, `GET /requests/{id}`, `POST /webhooks` and
 *   `GET /.well-known/jwks.json` (protocol §11). All but the key set need core's signature; an
 *   unsigned, forged or replayed request gets 401 and has no effect.
 */
export async function ownResponse(
  inst: Instance,
  request: Request,
  defer: (work: Promise<unknown>) => void,
): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if ((Object.values(APP_WELL_KNOWN) as string[]).includes(pathname)) {
    return wellKnown(inst, request, pathname);
  }
  if (pathname === JWKS_PATH && request.method === "GET") return jwks(inst);
  const base = inst.basePath;
  if (base !== "" && !pathname.startsWith(`${base}/`)) return undefined;
  return forCore(inst, request, pathname.slice(base.length), defer);
}
