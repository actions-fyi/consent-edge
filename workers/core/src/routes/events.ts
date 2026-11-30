/**
 * `POST /v1/events` (protocol §9, §11): events that need no proof, from the app's server or the
 * middleware.
 */
import type { StoredEvent } from "@consentedge/schema";
import { afterStored } from "../requests/erasure.ts";
import { ROUTES } from "@consentedge/schema";
import { Hono } from "hono";
import { requireCaller } from "../auth/app-token.ts";
import type { CoreEnv } from "../env.ts";
import { intake, parseBatch } from "../events/intake.ts";
import { jsonBody } from "../http/validate.ts";
import { pokeApp, pokeGate } from "../consents/record.ts";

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
    // What one of the two recorded, the other does not have yet: a withdrawal takes effect at
    // once. The middleware's records go to the app, the app's to the middleware of its site.
    const subjects = new Set<string>();
    const stored: StoredEvent[] = [];
    response.results.forEach((result, index) => {
      const event = events[index];
      if (result.status !== "stored" || event === undefined) return;
      subjects.add(event.subject);
      stored.push({ ...event, id: result.id } as StoredEvent);
    });
    // Requests of the middleware are followed, and a completed erasure removes the proofs.
    await afterStored(
      { store: c.var.store, queue: c.env.WEBHOOK_QUEUE, origin: c.var.config.origin },
      caller.app.id,
      stored,
    );
    if (subjects.size > 0) {
      const queue = c.env.WEBHOOK_QUEUE;
      const { origin } = c.var.config;
      if (caller.kind === "gate") {
        await pokeApp({ queue, origin }, caller.app.id, [...subjects]);
      } else {
        await pokeGate({ queue, origin }, caller.app.id, [...subjects]);
      }
    }
    return c.json(response);
  });

  return routes;
}
