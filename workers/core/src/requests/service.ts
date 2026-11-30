/**
 * Data-subject requests (protocol §11). Core records a request, hands it to the app, follows
 * its status and records its completion. The data itself stays in the app. What core holds of
 * the party beside the records, the proofs of consent, is removed when an erasure of everything
 * is completed (protocol §7, "Proof of consent").
 *
 * How the app reports: either way ends in {@link applyStatus}.
 *
 * - Core polls `GET /requests/{id}` at the app, on a schedule and when the user looks at the
 *   request.
 * - The app may call `POST /v1/requests/{id}/status` at core, authenticated like every call of
 *   an app server, with the same document it would answer a poll with.
 */
import {
  APP_ROUTES,
  buildPath,
  RequestAcceptedResponseSchema,
  RequestStatusResponseSchema,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type { RequestKind, RequestStatusResponse } from "@consentedge/schema";
import * as v from "valibot";
import { recordCoreEvent, type RecordContext } from "../events/core-events.ts";
import type { UserCaller } from "../env.ts";
import type { AppRecord, RequestRecord } from "../store/index.ts";
import { enqueueDispatch, enqueueWebhook } from "../webhooks/messages.ts";
import { callApp, type OutboundContext } from "../webhooks/outbound.ts";
import { oneMonthAfter } from "./deadline.ts";
import type { RequestView } from "./types.ts";

export type { RequestView } from "./types.ts";

/** Adds what is derived to a stored request. */
export function viewRequest(request: RequestRecord, now: number): RequestView {
  return {
    ...request,
    overdue: request.status !== "completed" && timestampMs(request.deadline) < now,
  };
}

/**
 * Files a request for the session's subject: records `request_export` or `request_erasure` with
 * a deadline one month ahead, stores the request, and enqueues its hand-over to the app and the
 * `request.created` webhook. Nothing here waits for the app.
 */
export async function fileRequest(
  context: RecordContext,
  user: UserCaller,
  kind: RequestKind,
  declaration?: string,
): Promise<RequestRecord> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const createdAt = toTimestamp(context.now);
  const deadline = oneMonthAfter(context.now);
  const common = {
    v: 0,
    app: user.app.id,
    subject: user.claims.sbj,
    actor: user.claims.sub,
    authority: user.claims.auth,
    request: id,
    deadline,
    occurredAt: createdAt,
    origin: "core",
  } as const;
  const event = await recordCoreEvent(
    context,
    user.app.id,
    kind === "export"
      ? { ...common, type: "request_export" }
      : {
          ...common,
          type: "request_erasure",
          ...(declaration === undefined ? {} : { declaration }),
        },
  );
  const request = await context.store.createRequest({
    id,
    app: user.app.id,
    subject: user.claims.sbj,
    kind,
    declaration: declaration ?? null,
    deadline,
    event: event.id,
    createdAt,
  });
  await enqueueDispatch(context.queue, id, context.origin);
  await enqueueWebhook(
    context.queue,
    user.app.id,
    {
      type: "request.created",
      request: id,
      kind,
      subject: request.subject,
      ...(declaration === undefined ? {} : { declaration }),
      deadline,
    },
    context.origin,
  );
  return request;
}

/** What handing a request to its app came to. */
export type DispatchOutcome =
  /** The app accepted it, or there is nothing to do. */
  | "done"
  /** The app has no base URL: the request waits for the deployer. */
  | "no_endpoint"
  /** The app did not accept it; try again later. */
  | "retry";

/**
 * Hands a pending request to the app: a signed `POST /export` or `POST /erase` with core's
 * request ID, the subject and the deadline. On success the request is `in_progress` under the
 * ID the app answered with.
 */
export async function dispatchRequest(
  context: OutboundContext & Pick<RecordContext, "store">,
  id: string,
): Promise<DispatchOutcome> {
  const request = await context.store.getRequest(id);
  if (!request || request.status !== "pending") return "done";
  const app = await context.store.getApp(request.app);
  if (!app || app.baseUrl === null) return "no_endpoint";
  const route = request.kind === "export" ? APP_ROUTES.export : APP_ROUTES.erase;
  let response: Response | null;
  try {
    response = await callApp(context, app, route, route.path, {
      request: request.id,
      subject: request.subject,
      ...(request.kind === "erasure" && request.declaration !== null
        ? { declaration: request.declaration }
        : {}),
      deadline: request.deadline,
    });
  } catch {
    return "retry";
  }
  if (!response?.ok) return "retry";
  const accepted = v.safeParse(
    RequestAcceptedResponseSchema,
    await response.json().catch(() => null),
  );
  if (!accepted.success) return "retry";
  const updatedAt = toTimestamp(context.deps.now());
  const moved = await context.store.updateRequest(
    id,
    { status: "in_progress", appRequestId: accepted.output.id, updatedAt },
    ["pending"],
  );
  // The app may have reported its status before this hand-over returned. The request is then no
  // longer pending, but the ID under which the app tracks it is still needed to ask the app.
  if (!moved) {
    await context.store.updateRequest(id, { appRequestId: accepted.output.id, updatedAt });
  }
  return "done";
}

/**
 * Applies what the app reports about a request. `completed` records `request_completed` (once),
 * marks the request completed, removes the party's proofs of consent after an erasure of
 * everything, and pokes the app's sync; `failed` and `in_progress` update the
 * status. A completed request never changes again.
 */
export async function applyStatus(
  context: RecordContext,
  request: RequestRecord,
  report: Pick<RequestStatusResponse, "status" | "completedAt">,
): Promise<RequestRecord> {
  if (request.status === "completed" || report.status === request.status) return request;
  const updatedAt = toTimestamp(context.now);
  if (report.status !== "completed") {
    // A report cannot take a request back to `pending`: that state means "not handed over yet".
    if (report.status === "pending") return request;
    const updated = await context.store.updateRequest(
      request.id,
      { status: report.status, updatedAt },
      ["pending", "in_progress", "failed"],
    );
    return updated ?? request;
  }
  // The app's own completion time makes the event the same however often completion is reported.
  // It is taken only if it lies between the request's creation and now.
  const reported = report.completedAt;
  const completedAt =
    reported !== undefined && reported >= request.createdAt && timestampMs(reported) <= context.now
      ? reported
      : updatedAt;
  const event = await recordCoreEvent(context, request.app, {
    v: 0,
    app: request.app,
    type: "request_completed",
    subject: request.subject,
    request: request.id,
    occurredAt: completedAt,
    origin: "core",
  });
  const updated = await context.store.updateRequest(
    request.id,
    { status: "completed", completionEvent: event.id, completedAt, updatedAt },
    ["pending", "in_progress", "failed"],
  );
  // An erasure of everything also removes what core keeps beside the party's records.
  if (request.kind === "erasure" && request.declaration === null) {
    await context.store.deleteProofs(request.app, request.subject);
  }
  return updated ?? (await context.store.getRequest(request.id)) ?? request;
}

/**
 * Asks the app for the status of a request it accepted (`GET /requests/{id}`, signed) and applies
 * the answer. Returns the request and, for a completed export, the download link the app offers.
 * If the app cannot be asked or answers nonsense, the stored request comes back unchanged.
 */
export async function refreshRequest(
  context: RecordContext & OutboundContext,
  request: RequestRecord,
  app: AppRecord | null,
): Promise<RequestView> {
  const view = (record: RequestRecord): RequestView => viewRequest(record, context.now);
  if (!app || request.appRequestId === null || request.status === "pending") return view(request);
  let report: RequestStatusResponse;
  try {
    const path = buildPath(APP_ROUTES.request, { id: request.appRequestId });
    const response = await callApp(context, app, APP_ROUTES.request, path);
    if (!response?.ok) return view(request);
    const body: unknown = await response.json();
    const parsed = v.safeParse(RequestStatusResponseSchema, body);
    if (parsed.success) {
      report = parsed.output;
    } else {
      // A link that is not an https URL is dropped; the status itself still counts.
      const { download: _download, ...rest } = body as Record<string, unknown>;
      report = v.parse(RequestStatusResponseSchema, rest);
    }
  } catch {
    return view(request);
  }
  const updated = await applyStatus(context, request, report);
  return {
    ...view(updated),
    ...(report.download !== undefined && updated.status === "completed"
      ? { download: report.download }
      : {}),
  };
}

/** Most requests one scheduled run asks the apps about. */
const POLL_LIMIT = 50;

/** How long a request waits for its hand-over before the scheduled run tries it again. */
export const REDISPATCH_AFTER_MS = 15 * 60_000;

/**
 * Enqueues the hand-over again for requests that are still `pending` long after they were filed:
 * the queue gave up on the app, or the app had no base URL then. At most {@link POLL_LIMIT} per
 * run; each is tried again no sooner than {@link REDISPATCH_AFTER_MS} later. Returns how many.
 */
export async function redispatchPending(
  context: Pick<RecordContext, "store" | "queue" | "now" | "origin">,
): Promise<number> {
  const pending = await context.store.listRequests({ status: "pending", limit: POLL_LIMIT });
  let enqueued = 0;
  for (const request of pending) {
    if (timestampMs(request.updatedAt) + REDISPATCH_AFTER_MS > context.now) continue;
    const touched = await context.store.updateRequest(
      request.id,
      { updatedAt: toTimestamp(context.now) },
      ["pending"],
    );
    if (!touched) continue;
    await enqueueDispatch(context.queue, request.id, context.origin);
    enqueued += 1;
  }
  return enqueued;
}

/**
 * Asks the apps about the requests they are working on (scheduled), and hands over again what
 * is still waiting ({@link redispatchPending}). Returns how many requests changed their status.
 */
export async function pollOpenRequests(context: RecordContext & OutboundContext): Promise<number> {
  await redispatchPending(context);
  const open = await context.store.listRequests({ status: "in_progress", limit: POLL_LIMIT });
  const apps = new Map<string, AppRecord | null>();
  let changed = 0;
  for (const request of open) {
    if (!apps.has(request.app)) apps.set(request.app, await context.store.getApp(request.app));
    const after = await refreshRequest(context, request, apps.get(request.app) ?? null);
    if (after.status !== request.status) changed += 1;
  }
  return changed;
}
