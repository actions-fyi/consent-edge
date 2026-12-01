/**
 * The consentedge middleware (protocol §12): a Worker on a site's routes, in front of the app.
 * It serves the consent page and enforces consent. No page view waits for core.
 */
import { normalizeRequestPath } from "@consentedge/schema";
import { readConfig } from "./config.ts";
import { handleRequest } from "./handle.ts";
import { refuse } from "./http.ts";
import { loadKeys } from "./keys.ts";
import { errorCode, log } from "./log.ts";
import type { OutboxMessage } from "./outbox.ts";
import { consumeDeadLetters, DEAD_LETTER_SUFFIX, runScheduled } from "./held.ts";
import { consume } from "./queue.ts";
import { ownRoute } from "./routes/own.ts";
import type { Runtime } from "./runtime.ts";
import { DEFAULT_SITE, siteOf } from "./site.ts";

async function runtimeFor(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  url: URL,
  options: { site: boolean },
): Promise<Runtime | string> {
  const config = readConfig(env, url);
  if (!config.ok) return config.variable;
  const runtime: Runtime = {
    env,
    config: config.config,
    site: DEFAULT_SITE,
    keys: await loadKeys(env),
    now: Date.now(),
    waitUntil: (promise) => ctx.waitUntil(promise),
  };
  // Work without a request only delivers. It reads the settings where it needs them (party.ts).
  if (options.site) runtime.site = await siteOf(runtime);
  return runtime;
}

/**
 * The request under the one spelling of its path (protocol §13): the middleware decides, and the
 * app is sent, the same path. `undefined` when the path does not decode.
 */
function normalised(request: Request): Request | undefined {
  const url = new URL(request.url);
  const path = normalizeRequestPath(url.pathname);
  if (path === undefined) return undefined;
  if (path === url.pathname) return request;
  url.pathname = path;
  return new Request(url, request);
}

/** Work without a request (the queues, the scheduled run) needs no site origin to reach core. */
function backgroundUrl(env: Env): URL {
  return new URL(env.SITE_ORIGIN || "https://site.invalid");
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      const runtime = await runtimeFor(env, ctx, new URL(request.url), { site: true });
      if (typeof runtime === "string") {
        log("misconfigured", { code: runtime });
        // Without its configuration the middleware can decide nothing, and forwards nothing.
        return refuse("internal", `The middleware is not configured: ${runtime}`);
      }
      const normal = normalised(request);
      // A path that does not decode names no route. It is not forwarded.
      if (!normal) return refuse("invalid_request", "The path is not a valid URL path");
      return (await ownRoute(runtime, normal)) ?? (await handleRequest(runtime, normal));
    } catch (error) {
      log("request_failed", { code: errorCode(error) });
      return refuse("internal");
    }
  },

  async queue(batch, env, ctx): Promise<void> {
    // The outbox has no request: the site's origin is not needed to deliver to core.
    const runtime = await runtimeFor(env, ctx, backgroundUrl(env), { site: false });
    if (typeof runtime === "string") {
      log("misconfigured", { code: runtime });
      batch.retryAll();
      return;
    }
    // The dead-letter queue is consumed too: what ran out of retries is held, not lost.
    if (batch.queue.endsWith(DEAD_LETTER_SUFFIX)) await consumeDeadLetters(batch, runtime);
    else await consume(batch, runtime);
  },

  async scheduled(_controller, env, ctx): Promise<void> {
    const runtime = await runtimeFor(env, ctx, backgroundUrl(env), { site: false });
    if (typeof runtime === "string") {
      log("misconfigured", { code: runtime });
      return;
    }
    // What core has not taken is offered again, and core is told what still waits.
    await runScheduled(runtime);
  },
} satisfies ExportedHandler<Env, OutboxMessage>;
