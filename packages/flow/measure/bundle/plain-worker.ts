/**
 * Bundle entry: the example Worker with only its plain and legacy routes, as it would be without
 * the framework. The difference to the full example Worker is what converting the routes adds.
 */
import { legacyUser } from "../../example/src/legacy.ts";
import { isPlainJob, plainDeliver, plainNewsletter } from "../../example/src/plain.ts";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const id = url.pathname.split("/").at(-1) ?? "";
    if (url.pathname.startsWith("/plain/newsletter/")) return plainNewsletter(env, id);
    if (url.pathname.startsWith("/legacy/users/")) return legacyUser(env, id);
    return new Response(null, { status: 404 });
  },
  async queue(batch): Promise<void> {
    for (const message of batch.messages) {
      if (isPlainJob(message.body)) await plainDeliver(message.body);
      message.ack();
    }
  },
} satisfies ExportedHandler<Env>;
