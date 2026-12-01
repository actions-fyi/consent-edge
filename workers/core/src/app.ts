/**
 * Assembles core's HTTP app from its route modules.
 *
 * Order matters: the protocol check and the request context come first; `/v1/*` gets the store
 * (and with it the schema check); each route module brings its own authentication.
 */
import { PROTOCOL_VERSION } from "@consentedge/schema";
import { Hono } from "hono";
import { defaultDeps } from "./deps.ts";
import type { CoreEnv, Deps } from "./env.ts";
import { context, withStore } from "./http/context.ts";
import { notFound, onError } from "./http/errors.ts";
import { protocol } from "./http/protocol.ts";
import { ADMIN_API, adminRoutes } from "./routes/admin.ts";
import { dashboardRoutes } from "./routes/dashboards.ts";
import { consentRoutes } from "./routes/consents.ts";
import { deletionRoutes } from "./routes/deletion.ts";
import { eventRoutes } from "./routes/events.ts";
import { policyRoutes } from "./routes/policy.ts";
import { reportRoutes } from "./routes/reports.ts";
import { syncRoutes } from "./routes/sync.ts";
import { USER_API, userRoutes } from "./routes/user.ts";
import { wellKnownRoutes } from "./routes/well-known.ts";

/**
 * Builds the app. Tests pass their own `fetch` (to serve a key set) or clock; bindings are
 * always the real ones from the environment.
 */
export function createApp(overrides: Partial<Deps> = {}): Hono<CoreEnv> {
  const app = new Hono<CoreEnv>();
  app.onError(onError);
  app.notFound(notFound);
  app.use("*", protocol());
  app.use("*", context({ ...defaultDeps(), ...overrides }));

  app.get("/", (c) => c.json({ name: "consentedge-core", protocol: PROTOCOL_VERSION }));
  app.route("/", wellKnownRoutes());

  app.use("/v1/*", withStore());
  app.route("/", eventRoutes());
  app.route("/", syncRoutes());
  app.route("/", policyRoutes());
  app.route("/", consentRoutes());
  app.route("/", reportRoutes());
  app.route("/", deletionRoutes());

  // The two dashboards' APIs: separate trees, each with its own authentication.
  app.route(ADMIN_API, adminRoutes());
  app.route(USER_API, userRoutes());
  // The dashboards themselves: static files, mounted after their APIs so `/admin/api` and
  // `/user/api` are never answered with a page.
  app.route("/", dashboardRoutes());

  return app;
}
