/**
 * The consentedge core Worker: entry point.
 *
 * Store access (Drizzle, the D1 binding) is allowed only inside `./store/`; `pnpm lint` checks it.
 */
import { createApp } from "./app.ts";
import { handleQueue } from "./queue.ts";
import { runScheduled } from "./scheduled.ts";

export { PublishLock } from "./policy/publish-lock.ts";
export { MigrationLock } from "./store/index.ts";

const app = createApp();

export default {
  fetch: app.fetch,
  queue: (batch, env, ctx) => handleQueue(batch, env, ctx),
  scheduled: async (controller, env) => {
    await runScheduled(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
