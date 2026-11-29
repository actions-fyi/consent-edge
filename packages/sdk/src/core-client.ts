/**
 * The app's calls to core (protocol §7, §9, §10): each carries the protocol header and a JWT
 * signed by the app, valid for one minute. Used only by background work, never by a request path.
 */
import {
  buildPath,
  EventsBatchResponseSchema,
  isProblem,
  isSupportedProtocol,
  JWKS_PATH,
  JwksSchema,
  ManifestCurrentResponseSchema,
  problemCode,
  PublishedPolicyVersionsResponseSchema,
  RequestStatusReportResponseSchema,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  ROUTES,
  signAppToken,
  SubjectEventsResponseSchema,
  SyncBucketResponseSchema,
  SyncRootResponseSchema,
  type EventRecord,
  type EventsBatchResponse,
  type Jwks,
  type ManifestCurrentResponse,
  type PublishedPolicyVersion,
  type RequestStatusReport,
  type RequestStatusReportResponse,
  type SubjectEventsResponse,
  type SubjectId,
  type SyncBucketResponse,
  type SyncRootResponse,
} from "@consentedge/schema";
import * as v from "valibot";
import type { Context } from "./context.ts";
import { CoreResponseError, CoreUnreachableError } from "./errors.ts";

const TOKEN_TTL_SEC = 60;

async function send(
  ctx: Context,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  authenticated = true,
): Promise<Response> {
  const headers: Record<string, string> = {
    accept: "application/json",
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
  };
  if (authenticated) {
    const { signer } = await ctx.signing();
    const iat = Math.floor(ctx.now() / 1000);
    const token = await signAppToken(
      {
        iss: ctx.app,
        aud: ctx.coreIssuer,
        iat,
        exp: iat + TOKEN_TTL_SEC,
        jti: crypto.randomUUID(),
      },
      signer,
    );
    headers["authorization"] = `Bearer ${token}`;
  }
  if (body !== undefined) headers["content-type"] = "application/json";
  try {
    return await ctx.fetch(`${ctx.coreUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (cause) {
    throw new CoreUnreachableError("Core could not be reached", { cause });
  }
}

async function fail(response: Response): Promise<never> {
  let code: string | undefined;
  try {
    const body: unknown = await response.json();
    if (isProblem(body)) code = problemCode(body);
  } catch {
    // Not JSON: the status has to do.
  }
  throw new CoreResponseError(`Core answered ${response.status}`, response.status, code);
}

async function parse<S extends v.GenericSchema>(
  schema: S,
  response: Response,
  options: { versioned?: boolean } = {},
): Promise<v.InferOutput<S>> {
  // Every response carries the protocol version (protocol §1); a reader rejects one it does not
  // know (§11), whatever the body looks like.
  if (options.versioned !== false && !isSupportedProtocol(response.headers.get(PROTOCOL_HEADER))) {
    throw new CoreResponseError(
      "Core answered without a protocol version this SDK supports",
      response.status,
      "unsupported_protocol_version",
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new CoreResponseError("Core's answer is not JSON", response.status);
  }
  const parsed = v.safeParse(schema, body);
  if (!parsed.success) {
    throw new CoreResponseError("Core's answer does not follow the protocol", response.status);
  }
  return parsed.output;
}

/** `POST /v1/events`: submits up to 500 events, without their IDs (protocol §7). */
export async function postEvents(
  ctx: Context,
  events: readonly EventRecord[],
): Promise<EventsBatchResponse> {
  const response = await send(ctx, "POST", buildPath(ROUTES.events), { events });
  if (!response.ok) return fail(response);
  const parsed = await parse(EventsBatchResponseSchema, response);
  if (parsed.results.length !== events.length) {
    throw new CoreResponseError("Core answered for another number of events", response.status);
  }
  return parsed;
}

/** `GET /v1/sync/root` (protocol §7). */
export async function getSyncRoot(ctx: Context): Promise<SyncRootResponse> {
  const response = await send(ctx, "GET", buildPath(ROUTES.syncRoot));
  return response.ok ? parse(SyncRootResponseSchema, response) : fail(response);
}

/** `GET /v1/sync/buckets/{n}` (protocol §7). */
export async function getSyncBucket(ctx: Context, n: number): Promise<SyncBucketResponse> {
  const response = await send(ctx, "GET", buildPath(ROUTES.syncBucket, { n }));
  return response.ok ? parse(SyncBucketResponseSchema, response) : fail(response);
}

/**
 * `GET /v1/subjects/{subject}/events` (protocol §7). `null` when core answers 404: it holds
 * nothing for the subject.
 */
export async function getSubjectEvents(
  ctx: Context,
  subject: SubjectId,
): Promise<SubjectEventsResponse | null> {
  const response = await send(ctx, "GET", buildPath(ROUTES.subjectEvents, { subject }));
  if (response.status === 404) return null;
  return response.ok ? parse(SubjectEventsResponseSchema, response) : fail(response);
}

/**
 * `GET /v1/apps/{app}/manifests/current` (protocol §10). `null` when core answers 404: nothing is
 * published for the app.
 */
export async function getCurrentManifest(ctx: Context): Promise<ManifestCurrentResponse | null> {
  const response = await send(ctx, "GET", buildPath(ROUTES.manifestCurrent, { app: ctx.app }));
  if (response.status === 404) return null;
  return response.ok ? parse(ManifestCurrentResponseSchema, response) : fail(response);
}

/**
 * `GET /v1/apps/{app}/policy-versions` (protocol §10): the policy versions in force, as the
 * `policy.published` webhooks announced them. `null` when core answers 404: it does not know the
 * app or the endpoint.
 */
export async function getPublishedPolicyVersions(
  ctx: Context,
): Promise<PublishedPolicyVersion[] | null> {
  const response = await send(ctx, "GET", buildPath(ROUTES.policyVersions, { app: ctx.app }));
  if (response.status === 404) return null;
  if (!response.ok) return fail(response);
  return (await parse(PublishedPolicyVersionsResponseSchema, response)).policyVersions;
}

/**
 * `POST /v1/requests/{id}/status` (protocol §10): tells core how far a data-subject request is.
 * `null` when core answers 404: the request is not one of core's.
 */
export async function postRequestStatus(
  ctx: Context,
  id: string,
  report: RequestStatusReport,
): Promise<RequestStatusReportResponse | null> {
  const response = await send(ctx, "POST", buildPath(ROUTES.requestStatus, { id }), report);
  if (response.status === 404) return null;
  return response.ok ? parse(RequestStatusReportResponseSchema, response) : fail(response);
}

/** Core's key set from `/.well-known/jwks.json` (protocol §1). Sent without a token. */
export async function getCoreJwks(ctx: Context): Promise<Jwks> {
  const response = await send(ctx, "GET", JWKS_PATH, undefined, false);
  // The key set is a plain JWKS document, served to anyone; it is not a protocol body.
  return response.ok ? parse(JwksSchema, response, { versioned: false }) : fail(response);
}
