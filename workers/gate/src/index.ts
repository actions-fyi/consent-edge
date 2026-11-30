/**
 * The consentedge middleware (protocol §12): a Worker on a site's routes, in front of the app.
 * It serves the consent page and enforces consent. No page view waits for core.
 */
import { readConfig } from "./config.ts";
import { handleRequest } from "./handle.ts";
import { refuse } from "./http.ts";
import { loadKeys } from "./keys.ts";
import { errorCode, log } from "./log.ts";
import type { OutboxMessage } from "./outbox.ts";
import { consume } from "./queue.ts";
import { ownRoute } from "./routes/own.ts";
import type { Runtime } from "./runtime.ts";

async function runtimeFor(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  url: URL,
): Promise<Runtime | string> {
  const config = readConfig(env, url);
  if (!config.ok) return config.variable;
  return {
    env,
    config: config.config,
    keys: await loadKeys(env),
    now: Date.now(),
    waitUntil: (promise) => ctx.waitUntil(promise),
  };
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      const runtime = await runtimeFor(env, ctx, new URL(request.url));
      if (typeof runtime === "string") {
        log("misconfigured", { code: runtime });
        // Without its configuration the middleware can decide nothing, and forwards nothing.
        return refuse("internal", `The middleware is not configured: ${runtime}`);
      }
      return (await ownRoute(runtime, request)) ?? (await handleRequest(runtime, request));
    } catch (error) {
      log("request_failed", { code: errorCode(error) });
      return refuse("internal");
    }
  },

  async queue(batch, env, ctx): Promise<void> {
    // The outbox has no request: the site's origin is not needed to deliver to core.
    const runtime = await runtimeFor(env, ctx, new URL(env.SITE_ORIGIN || "https://site.invalid"));
    if (typeof runtime === "string") {
      log("misconfigured", { code: runtime });
      batch.retryAll();
      return;
    }
    await consume(batch, runtime);
  },
} satisfies ExportedHandler<Env, OutboxMessage>;
