/**
 * The deletion task endpoints (protocol §7, "Holdings and deletion"; §11) and the report of
 * waiting records (protocol §11, "Waiting records").
 */
import {
  DeletionTasksRequestSchema,
  DeletionTaskStatusSchema,
  HashSchema,
  MAX_DELETION_TASKS_PER_BATCH,
  RequestIdSchema,
  ROUTES,
  SubjectSchema,
  TimestampSchema,
  TOKEN_TYPES,
  toTimestamp,
  WaitingReportSchema,
} from "@consentedge/schema";
import type {
  DeletionTaskDoneResponse,
  DeletionTasksListResponse,
  DeletionTasksResponse,
  WaitingReportResponse,
} from "@consentedge/schema";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import * as v from "valibot";
import { requireAdmin } from "../auth/admin.ts";
import { bearerToken, requireCaller, unverifiedType } from "../auth/app-token.ts";
import { forbidden } from "../auth/refusal.ts";
import type { CoreEnv } from "../env.ts";
import type { RecordContext } from "../events/core-events.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { contactOf, isContact, loadSettings, privacyContactOf } from "../policy/settings.ts";
import { completeDeletionTask, storedTask, takeDeletionTasks } from "../requests/tasks.ts";
import type { DeletionTaskFilter, DeletionTaskRecord, Store } from "../store/index.ts";
import { appOf } from "./policy.ts";

const CURSOR_SEPARATOR = " ";

const CursorSchema = v.pipe(
  v.string(),
  v.maxLength(256),
  v.transform((value) => value.split(CURSOR_SEPARATOR)),
  v.tuple([TimestampSchema, HashSchema]),
);

/** Valibot schema for the query of the task listings (protocol §11): all members narrow it. */
export const DeletionTaskQuerySchema = v.object({
  status: v.exactOptional(DeletionTaskStatusSchema),
  subject: v.exactOptional(SubjectSchema),
  request: v.exactOptional(RequestIdSchema),
  cursor: v.exactOptional(CursorSchema),
});

/** One page of deletion tasks, oldest first, and the cursor of the next page or `null`. */
export async function pageOfTasks(
  store: Pick<Store, "listDeletionTasks">,
  query: v.InferOutput<typeof DeletionTaskQuerySchema>,
  app?: string,
): Promise<{ tasks: DeletionTaskRecord[]; next: string | null }> {
  const { cursor, ...narrow } = query;
  const filter: DeletionTaskFilter = {
    ...narrow,
    ...(app === undefined ? {} : { app }),
    ...(cursor === undefined ? {} : { after: { createdAt: cursor[0], id: cursor[1] } }),
    // One more than a page holds says whether there is a next page.
    limit: MAX_DELETION_TASKS_PER_BATCH + 1,
  };
  const rows = await store.listDeletionTasks(filter);
  const tasks = rows.slice(0, MAX_DELETION_TASKS_PER_BATCH);
  const last = tasks.at(-1);
  const next =
    rows.length > tasks.length && last !== undefined
      ? [last.task.createdAt, last.id].join(CURSOR_SEPARATOR)
      : null;
  return { tasks, next };
}

function recordContext(c: Context<CoreEnv>): RecordContext {
  return {
    store: c.var.store,
    queue: c.env.WEBHOOK_QUEUE,
    now: c.var.deps.now(),
    origin: c.var.config.origin,
  };
}

/**
 * `POST …/deletion-tasks/{id}/done`: the privacy contact of the app marks a task done. Answers
 * 403 `not_privacy_contact` for another administrator and `not_found` for a task the app does
 * not have. Doing it again changes nothing.
 */
export async function taskDone(c: Context<CoreEnv>): Promise<Response> {
  const app = await appOf(c);
  const id = parseInput(HashSchema, c.req.param("id"), "task ID");
  const settings = await loadSettings(c.var.store);
  if (!isContact(privacyContactOf(settings, app), c.var.admin)) {
    throw forbidden("not_privacy_contact", "Only the privacy contact marks a deletion task done.");
  }
  const task = await completeDeletionTask(recordContext(c), app.id, id, contactOf(c.var.admin));
  if (!task) throw new HttpProblem("not_found", { detail: "No such deletion task." });
  const response: DeletionTaskDoneResponse = { task: storedTask(task) };
  return c.json(response);
}

/**
 * The listing is read by the app, with an app token, and by the privacy contact, with the admin
 * sign-in. The type of the bearer token says which check applies.
 */
function requireAppOrAdmin(): MiddlewareHandler<CoreEnv> {
  const asApp = requireCaller("app");
  const asAdmin = requireAdmin();
  return (c, next) => {
    const token = bearerToken(c);
    const type = token === undefined ? undefined : unverifiedType(token);
    return type === TOKEN_TYPES.app || type === TOKEN_TYPES.gate
      ? asApp(c, next)
      : asAdmin(c, next);
  };
}

/** Deletion tasks and waiting reports. */
export function deletionRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.post(ROUTES.deletionTasks.path, requireCaller("app"), async (c) => {
    const input = parseInput(DeletionTasksRequestSchema, await jsonBody(c), "tasks");
    const results = await takeDeletionTasks(recordContext(c), c.var.caller.app.id, input.tasks);
    const response: DeletionTasksResponse = { results };
    return c.json(response);
  });

  routes.get(ROUTES.deletionTaskList.path, requireAppOrAdmin(), async (c) => {
    const app = await appOf(c);
    const query = parseInput(DeletionTaskQuerySchema, c.req.query(), "query");
    const page = await pageOfTasks(c.var.store, query, app.id);
    const response: DeletionTasksListResponse = {
      tasks: page.tasks.map(storedTask),
      next: page.next,
    };
    return c.json(response);
  });

  routes.post(ROUTES.deletionTaskDone.path, requireAdmin(), (c) => taskDone(c));

  // A Worker says how many records it holds for retry. The token says which Worker it is.
  routes.post(ROUTES.waiting.path, requireCaller("gate", "app"), async (c) => {
    const input = parseInput(WaitingReportSchema, await jsonBody(c), "report");
    const { caller, store } = c.var;
    const held = await store.putWaitingReport({
      app: caller.app.id,
      source: caller.kind,
      waiting: input.waiting,
      since: input.since,
      reportedAt: input.reportedAt,
      receivedAt: toTimestamp(c.var.deps.now()),
    });
    const response: WaitingReportResponse = {
      source: held.source,
      waiting: held.waiting,
      since: held.since,
      reportedAt: held.reportedAt,
    };
    return c.json(response);
  });

  return routes;
}
