/** The entry of the fixture app. */
import { withConsentedge } from "@consentedge/sdk";
import { Mailer } from "./newsletter.ts";
import { app } from "./routes.ts";
import { jobs, pageViews, users } from "./stores.ts";

interface Env {
  DB: unknown;
}

const mailer = new Mailer();

async function consume(batch: { messages: unknown[] }): Promise<void> {
  for (const message of batch.messages) {
    await jobs.receive(message, (draft) => mailer.deliver(draft));
  }
}

export default withConsentedge<Env>((env) => ({ db: env.DB, stores: [users, pageViews, jobs] }), {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  queue: (batch) => consume(batch),
  scheduled: () => undefined,
});
