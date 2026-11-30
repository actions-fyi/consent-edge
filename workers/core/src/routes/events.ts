/**
 * `POST /v1/events` (protocol §9, §11): events that need no proof, from the app's server or the
 * middleware.
 */
import { ROUTES } from "@consentedge/schema";
import { Hono } from "hono";
import { requireCaller } from "../auth/app-token.ts";
import type { CoreEnv } from "../env.ts";
import { intake, parseBatch } from "../events/intake.ts";
import { jsonBody } from "../http/validate.ts";
import { pokeApp } from "../consents/record.ts";

/** Event intake for app servers and middlewares. */
export function eventRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.post(ROUTES.events.path, requireCaller("app", "gate"), async (c) => {
    const events = parseBatch(await jsonBody(c));
    const { caller } = c.var;
    const response = await intake(c.var.store, caller.app.id, events, {
      now: c.var.deps.now(),
      skewWindowMs: c.var.config.skewWindowMs,
      caller: caller.kind,
    });
    // What the middleware recorded, the app does not have yet: a withdrawal takes effect at once.
    if (caller.kind === "gate") {
      const subjects = new Set<string>();
      response.results.forEach((result, index) => {
        const subject = events[index]?.subject;
        if (result.status === "stored" && subject !== undefined) subjects.add(subject);
      });
      if (subjects.size > 0) {
        await pokeApp({ queue: c.env.WEBHOOK_QUEUE, origin: c.var.config.origin }, caller.app.id, [
          ...subjects,
        ]);
      }
    }
    return c.json(response);
  });

  return routes;
}
