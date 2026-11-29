/**
 * Middleware that prepares what routes work with: dependencies, configuration, and the store.
 */
import type { MiddlewareHandler } from "hono";
import { readConfig } from "../config.ts";
import type { CoreEnv, Deps } from "../env.ts";
import { ensureSchema, openStore } from "../store/index.ts";

/** Sets `c.var.deps` and `c.var.config` for every request. */
export function context(deps: Deps): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    c.set("deps", deps);
    c.set("config", readConfig(c.env, c.req.url));
    await next();
  };
}

/**
 * Makes the store available as `c.var.store`. The first request an isolate serves through this
 * middleware checks that the database schema is current and migrates it if not (see
 * `store/migrate.ts`); that request reports the wait in a `Server-Timing` header.
 *
 * Mount it on every route tree that uses the store.
 */
export function withStore(): MiddlewareHandler<CoreEnv> {
  let reported = false;
  return async (c, next) => {
    const report = await ensureSchema(c.env);
    c.set("store", openStore(c.env));
    await next();
    if (!reported) {
      reported = true;
      c.res.headers.append(
        "server-timing",
        `schema;dur=${report.ms};desc="${report.viaLock ? "migrated" : "current"}"`,
      );
    }
  };
}
