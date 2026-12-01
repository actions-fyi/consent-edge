/**
 * The app's calls to core (protocol §9, §11): each carries the protocol header and a JWT signed
 * by the app, valid for one minute. Used only by background work, never by a request path. This
 * is the only module of the SDK that sends requests to core.
 */
import {
  buildPath,
  DeletionTasksListResponseSchema,
  DeletionTasksResponseSchema,
  EventsBatchResponseSchema,
  isProblem,
  isSupportedProtocol,
  JWKS_PATH,
  JwksSchema,
  PolicyInForceResponseSchema,
  problemCode,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  RequestStatusReportResponseSchema,
  ROUTES,
  signAppToken,
  SiteSettingsSchema,
  SubjectEventsResponseSchema,
  SyncBucketResponseSchema,
  SyncRootResponseSchema,
  WaitingReportResponseSchema,
  type DeletionTask,
  type DeletionTasksListResponse,
  type DeletionTasksResponse,
  type EventRecord,
  type EventsBatchResponse,
  type Jwks,
  type PolicyInForceResponse,
  type RequestStatusReport,
  type RequestStatusReportResponse,
  type SiteSettings,
  type SubjectEventsResponse,
  type SubjectId,
  type SyncBucketResponse,
  type SyncRootResponse,
  type WaitingReport,
  type WaitingReportResponse,
} from "@consentedge/schema";
import * as v from "valibot";
import { CoreResponseError, CoreUnreachableError } from "./errors.ts";
import type { Instance } from "./instance.ts";

const TOKEN_TTL_SEC = 60;

async function send(
  inst: Instance,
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
    const { signer } = await inst.signing();
    const iat = Math.floor(inst.now() / 1000);
    const token = await signAppToken(
      {
        iss: inst.app,
        aud: inst.coreIssuer,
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
    return await inst.fetch(`${inst.coreUrl}${path}`, {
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
  // know, whatever the body looks like.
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

/** `POST /v1/events`: submits up to 500 events, without their IDs (protocol §11). */
export async function postEvents(
  inst: Instance,
  events: readonly EventRecord[],
): Promise<EventsBatchResponse> {
  const response = await send(inst, "POST", buildPath(ROUTES.events), { events });
  if (!response.ok) return fail(response);
  const parsed = await parse(EventsBatchResponseSchema, response);
  if (parsed.results.length !== events.length) {
    throw new CoreResponseError("Core answered for another number of events", response.status);
  }
  return parsed;
}

/** `GET /v1/sync/root` (protocol §9). */
export async function getSyncRoot(inst: Instance): Promise<SyncRootResponse> {
  const response = await send(inst, "GET", buildPath(ROUTES.syncRoot));
  return response.ok ? parse(SyncRootResponseSchema, response) : fail(response);
}

/** `GET /v1/sync/buckets/{n}` (protocol §9). */
export async function getSyncBucket(inst: Instance, n: number): Promise<SyncBucketResponse> {
  const response = await send(inst, "GET", buildPath(ROUTES.syncBucket, { n }));
  return response.ok ? parse(SyncBucketResponseSchema, response) : fail(response);
}

/**
 * `GET /v1/subjects/{subject}/events` (protocol §9). `null` when core answers 404: it holds
 * nothing for the subject.
 */
export async function getSubjectEvents(
  inst: Instance,
  subject: SubjectId,
): Promise<SubjectEventsResponse | null> {
  const response = await send(inst, "GET", buildPath(ROUTES.subjectEvents, { subject }));
  if (response.status === 404) return null;
  return response.ok ? parse(SubjectEventsResponseSchema, response) : fail(response);
}

/**
 * `GET /v1/apps/{app}/policy` (protocol §11): the policy version in force. `null` when core
 * answers 404: none is in force.
 */
export async function getPolicyInForce(inst: Instance): Promise<PolicyInForceResponse | null> {
  const response = await send(inst, "GET", buildPath(ROUTES.policyInForce, { app: inst.app }));
  if (response.status === 404) return null;
  if (!response.ok) return fail(response);
  const parsed = await parse(PolicyInForceResponseSchema, response);
  if (parsed.version.app !== inst.app) {
    throw new CoreResponseError("Core sent the policy of another app", response.status);
  }
  return parsed;
}

/**
 * `POST /v1/requests/{id}/status` (protocol §11): tells core how far a data-subject request is.
 * `null` when core answers 404: the request is not one of core's.
 */
export async function postRequestStatus(
  inst: Instance,
  id: string,
  report: RequestStatusReport,
): Promise<RequestStatusReportResponse | null> {
  const response = await send(inst, "POST", buildPath(ROUTES.requestStatus, { id }), report);
  if (response.status === 404) return null;
  return response.ok ? parse(RequestStatusReportResponseSchema, response) : fail(response);
}

/**
 * `GET /v1/apps/{app}/settings` (protocol §11, "Site settings"): what an administrator set for
 * the site, with the validity of a consent and the ask-again lead. `null` when core answers 404.
 */
export async function getSiteSettings(inst: Instance): Promise<SiteSettings | null> {
  const response = await send(inst, "GET", buildPath(ROUTES.siteSettings, { app: inst.app }));
  if (response.status === 404) return null;
  return response.ok ? parse(SiteSettingsSchema, response) : fail(response);
}

/**
 * `POST /v1/apps/{app}/deletion-tasks` (protocol §11): hands core up to 500 deletion tasks,
 * without their IDs. Sending a task again changes nothing.
 */
export async function postDeletionTasks(
  inst: Instance,
  tasks: readonly DeletionTask[],
): Promise<DeletionTasksResponse> {
  const path = buildPath(ROUTES.deletionTasks, { app: inst.app });
  const response = await send(inst, "POST", path, { tasks });
  if (!response.ok) return fail(response);
  const parsed = await parse(DeletionTasksResponseSchema, response);
  if (parsed.results.length !== tasks.length) {
    throw new CoreResponseError("Core answered for another number of tasks", response.status);
  }
  return parsed;
}

/**
 * `GET /v1/apps/{app}/deletion-tasks` (protocol §11): one page of the tasks core keeps for a
 * subject that were marked done, to catch up on a lost `deletion_task.done` webhook.
 */
export async function getDoneDeletionTasks(
  inst: Instance,
  subject: SubjectId,
  cursor?: string,
): Promise<DeletionTasksListResponse> {
  const path = buildPath(
    ROUTES.deletionTaskList,
    { app: inst.app },
    { status: "done", subject, cursor },
  );
  const response = await send(inst, "GET", path);
  return response.ok ? parse(DeletionTasksListResponseSchema, response) : fail(response);
}

/**
 * `POST /v1/apps/{app}/waiting` (protocol §11, "Waiting records"): tells core how many records
 * the app holds for retry, and since when. It names no party and no record.
 */
export async function postWaiting(
  inst: Instance,
  report: WaitingReport,
): Promise<WaitingReportResponse> {
  const response = await send(inst, "POST", buildPath(ROUTES.waiting, { app: inst.app }), report);
  return response.ok ? parse(WaitingReportResponseSchema, response) : fail(response);
}

/** Core's key set from `/.well-known/jwks.json` (protocol §1). Sent without a token. */
export async function getCoreJwks(inst: Instance): Promise<Jwks> {
  const response = await send(inst, "GET", JWKS_PATH, undefined, false);
  // The key set is a plain JWKS document, served to anyone; it is not a protocol body.
  return response.ok ? parse(JwksSchema, response, { versioned: false }) : fail(response);
}
