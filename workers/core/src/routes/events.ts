/**
 * `POST /v1/events` (protocol §6, §7).
 */
import { ROUTES } from "@consentedge/schema";
import { Hono } from "hono";
import { requireApp } from "../auth/app-token.ts";
import type { CoreEnv } from "../env.ts";
import { intake, parseBatch } from "../events/intake.ts";
import { jsonBody } from "../http/validate.ts";

/** Event intake for app servers. */
export function eventRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();
  routes.post(ROUTES.events.path, requireApp(), async (c) => {
    const events = parseBatch(await jsonBody(c));
    const response = await intake(c.var.store, c.var.caller.app.id, events, {
      now: c.var.deps.now(),
      skewWindowMs: c.var.config.skewWindowMs,
    });
    return c.json(response);
  });
  return routes;
}
