/**
 * The admin API: its own route tree with its own authentication (architecture, "Components":
 * "Core serves both dashboards as separate route trees with separate authentication").
 */
import { Hono } from "hono";
import { appAdminRoutes } from "../admin/apps.ts";
import { pluginAdminRoutes } from "../admin/plugins.ts";
import { policyAdminRoutes } from "../admin/policy.ts";
import { recordAdminRoutes } from "../admin/records.ts";
import { reportAdminRoutes } from "../admin/reports.ts";
import { setupRoutes } from "../admin/setup.ts";
import { taskAdminRoutes } from "../admin/tasks.ts";
import { requireAdmin } from "../auth/admin.ts";
import type { CoreEnv } from "../env.ts";
import { withStore } from "../http/context.ts";

/** Where the admin API is mounted. */
export const ADMIN_API = "/admin/api";

/** Everything under {@link ADMIN_API}. Every route requires an administrator. */
export function adminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();
  // Authentication comes first: a request that may not be here does not reach the database.
  routes.use("*", requireAdmin());
  routes.use("*", withStore());
  routes.use("*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });
  routes.get("/session", (c) => c.json({ identity: c.var.admin.identity }));

  routes.route("/", setupRoutes());
  routes.route("/", appAdminRoutes());
  routes.route("/", policyAdminRoutes());
  routes.route("/", reportAdminRoutes());
  routes.route("/", recordAdminRoutes());
  routes.route("/", taskAdminRoutes());
  routes.route("/", pluginAdminRoutes());
  return routes;
}
