/**
 * The example Worker of the flow prototype: one Worker with converted routes (through the
 * facade), a plain twin of the newsletter route, and an untouched legacy route.
 */
import { FlowError } from "../../src/index.ts";
import { legacyUser } from "./legacy.ts";
import { deliverJob, me, newsletter, putUser, refreshStats } from "./newsletter.ts";
import { withFlow } from "./open.ts";
import { isPlainJob, plainDeliver, plainNewsletter } from "./plain.ts";

const ID = "([A-Za-z0-9_-]{1,64})";
const route = (method: string, path: string): RegExp => new RegExp(`^${method} ${path}$`);
const NEWSLETTER = route("POST", `/newsletter/${ID}`);
const PLAIN_NEWSLETTER = route("POST", `/plain/newsletter/${ID}`);
const USER = route("PUT", `/users/${ID}`);
const ME = route("GET", `/me/${ID}`);
const LEGACY = route("GET", `/legacy/users/${ID}`);

async function handle(request: Request, env: Env): Promise<Response> {
  const key = `${request.method} ${new URL(request.url).pathname}`;
  let id: string | undefined;
  if ((id = NEWSLETTER.exec(key)?.[1])) return withFlow(env, (flow) => newsletter(flow, id!));
  if ((id = USER.exec(key)?.[1])) return withFlow(env, (flow) => putUser(flow, id!, request));
  if ((id = ME.exec(key)?.[1])) return withFlow(env, (flow) => me(flow, id!));
  if (key === "POST /stats") return withFlow(env, refreshStats);
  if ((id = PLAIN_NEWSLETTER.exec(key)?.[1])) return plainNewsletter(env, id);
  if ((id = LEGACY.exec(key)?.[1])) return legacyUser(env, id);
  return new Response(null, { status: 404 });
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (error) {
      // A refused flow is the client's or the developer's mistake, never a reason to retry.
      if (error instanceof FlowError) {
        const status = error.code === "input_invalid" ? 400 : 403;
        return Response.json({ code: error.code }, { status });
      }
      throw error;
    }
  },

  async queue(batch, env): Promise<void> {
    for (const message of batch.messages) {
      try {
        if (isPlainJob(message.body)) await plainDeliver(message.body);
        else await withFlow(env, (flow) => deliverJob(flow, message.body));
        message.ack();
      } catch (error) {
        // An envelope that is refused will be refused again: drop it. Anything else may pass later.
        if (error instanceof FlowError) message.ack();
        else message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env>;
