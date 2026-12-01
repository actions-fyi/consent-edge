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
  erasureProgress,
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

/** Adds what is derived to a stored request. `tasks` are its deletion tasks, if it has any. */
export function viewRequest(
  request: RequestRecord,
  now: number,
  tasks?: { total: number; open: number },
): RequestView {
  return {
    ...request,
    overdue: request.status !== "completed" && timestampMs(request.deadline) < now,
    tasks: { total: tasks?.total ?? 0, open: tasks?.open ?? 0 },
  };
}

/** Views of several requests, each with the count of its deletion tasks. */
export async function viewRequests(
  store: Pick<RecordContext["store"], "countDeletionTasksOf">,
  requests: readonly RequestRecord[],
  now: number,
): Promise<RequestView[]> {
  const counts = await store.countDeletionTasksOf(
    requests.filter((request) => request.kind === "erasure").map((request) => request.id),
  );
  return requests.map((request) => viewRequest(request, now, counts.get(request.id)));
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

/** The states from which a request can still move. A completed request never changes again. */
const NOT_COMPLETED = ["pending", "in_progress", "failed"] as const;

/**
 * Records the completion of a request: `request_completed` (once), which removes the party's
 * proofs of consent after an erasure of everything (erasure.ts), and the request as completed.
 */
async function recordCompletion(
  context: RecordContext,
  request: RequestRecord,
  completedAt: string,
): Promise<RequestRecord> {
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
    {
      status: "completed",
      completionEvent: event.id,
      completedAt,
      updatedAt: toTimestamp(context.now),
    },
    NOT_COMPLETED,
  );
  // What a completed erasure removes follows from the stored event (see erasure.ts), whoever
  // recorded the completion.
  return updated ?? (await context.store.getRequest(request.id)) ?? request;
}

/**
 * Completes an erasure request when nothing is left to wait for (protocol §7, "Holdings and
 * deletion"; `erasureProgress`): the app reported it as completed, core holds as many deletion
 * tasks of the request as the app says it made, and all of them are done. It is called whenever
 * one of the three may have changed: a report of the app, tasks that arrived, a task marked
 * done. Until then the request stays `in_progress`. `completedAt` is taken when the request
 * completes with this call's report; otherwise the completion is dated now.
 */
export async function settleErasure(
  context: RecordContext,
  request: RequestRecord,
  completedAt?: string,
): Promise<RequestRecord> {
  if (request.kind !== "erasure" || request.status === "completed") return request;
  if (request.reportedStatus !== "completed") return request;
  // The rule needs only how many tasks there are and how many are open: the counts stand for
  // the tasks.
  const { total, open } = await context.store.countDeletionTasks({ request: request.id });
  const progress = erasureProgress({
    reported: request.reportedStatus,
    expected: request.expectedTasks ?? 0,
    tasks: Array.from({ length: total }, (_, index) => ({
      status: index < open ? ("open" as const) : ("done" as const),
    })),
  });
  if (!progress.complete) return request;
  return recordCompletion(context, request, completedAt ?? toTimestamp(context.now));
}

/**
 * Applies what the app reports about a request. `completed` records `request_completed` (once),
 * marks the request completed, and pokes the app's sync; `failed` and `in_progress` update the
 * status. A completed request never changes again.
 *
 * For an erasure, `completed` says that the app's own part is done. Core keeps the report and
 * the number of deletion tasks the app made (`tasks`), and completes the request only when
 * {@link settleErasure} finds nothing left to wait for. Until then it is `in_progress`.
 */
export async function applyStatus(
  context: RecordContext,
  request: RequestRecord,
  report: Pick<RequestStatusResponse, "status" | "completedAt" | "tasks">,
): Promise<RequestRecord> {
  if (request.status === "completed") return request;
  const updatedAt = toTimestamp(context.now);
  if (report.status !== "completed") {
    // A report cannot take a request back to `pending`: that state means "not handed over yet".
    if (report.status === "pending" || report.status === request.status) return request;
    const updated = await context.store.updateRequest(
      request.id,
      { status: report.status, reportedStatus: report.status, updatedAt },
      NOT_COMPLETED,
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
  if (request.kind !== "erasure") return recordCompletion(context, request, completedAt);
  // What the app said before stands when this report names no number: a completion by hand in
  // the admin dashboard does not forget the tasks the app announced.
  const expectedTasks = report.tasks ?? request.expectedTasks ?? 0;
  const kept =
    request.reportedStatus === "completed" &&
    request.expectedTasks === expectedTasks &&
    request.status === "in_progress"
      ? request
      : ((await context.store.updateRequest(
          request.id,
          { status: "in_progress", reportedStatus: "completed", expectedTasks, updatedAt },
          NOT_COMPLETED,
        )) ?? request);
  return settleErasure(context, kept, completedAt);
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
  const view = async (record: RequestRecord): Promise<RequestView> =>
    viewRequest(
      record,
      context.now,
      record.kind === "erasure"
        ? await context.store.countDeletionTasks({ request: record.id })
        : undefined,
    );
  if (!app || request.appRequestId === null || request.status === "pending") return view(request);
  // The app said its part of the erasure is done: what is left are deletion tasks, and the app
  // is not asked again.
  if (request.kind === "erasure" && request.reportedStatus === "completed") {
    return view(await settleErasure(context, request));
  }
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
    ...(await view(updated)),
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
 * is still waiting ({@link redispatchPending}). An erasure whose app reported completion waits
 * for its deletion tasks only, and its app is not asked again. Returns how many requests changed
 * their status.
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
