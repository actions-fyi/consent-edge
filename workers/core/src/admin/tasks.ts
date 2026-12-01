/**
 * Deletion tasks and waiting records in the admin API (protocol §7, "Holdings and deletion";
 * §11, "Waiting records"): the privacy contact sees the manual deletion steps and marks them
 * done, and every administrator sees how many records wait for delivery and since when.
 */
import { Hono } from "hono";
import * as v from "valibot";
import type { CoreEnv } from "../env.ts";
import { parseInput } from "../http/validate.ts";
import { isContact, loadSettings, privacyContactOf } from "../policy/settings.ts";
import { DeletionTaskQuerySchema, pageOfTasks, taskDone } from "../routes/deletion.ts";
import type { AdminDeletionTasks, WaitingStatus } from "./types.ts";

const TaskQuerySchema = v.object({
  ...DeletionTaskQuerySchema.entries,
  app: v.exactOptional(v.string()),
});

/** The deletion task list, marking a task done, and the waiting records. */
export function taskAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  // The tasks across apps, oldest first, with whether the administrator asking may mark each
  // done: only the privacy contact of the task's app may.
  routes.get("/deletion-tasks", async (c) => {
    const { app, ...query } = parseInput(TaskQuerySchema, c.req.query(), "query");
    const { store, admin } = c.var;
    const [page, counts, settings, apps] = await Promise.all([
      pageOfTasks(store, query, app),
      store.countDeletionTasks(app === undefined ? {} : { app }),
      loadSettings(store),
      store.listApps(),
    ]);
    const contactFor = new Set(
      apps
        .filter((record) => isContact(privacyContactOf(settings, record), admin))
        .map((record) => record.id),
    );
    const response: AdminDeletionTasks = {
      tasks: page.tasks.map((task) => ({ ...task, mayDecide: contactFor.has(task.task.app) })),
      next: page.next,
      counts,
    };
    return c.json(response);
  });

  // The same handler as the protocol's route, for the dashboard's own tree.
  routes.post("/apps/:app/deletion-tasks/:id/done", (c) => taskDone(c));

  // How many records wait for delivery: what core holds itself, and what the middleware and the
  // app of each site last reported.
  routes.get("/waiting", async (c) => {
    const { store } = c.var;
    const [core, reports] = await Promise.all([store.countMessages(), store.listWaitingReports()]);
    const response: WaitingStatus = { core, reports };
    return c.json(response);
  });

  return routes;
}
