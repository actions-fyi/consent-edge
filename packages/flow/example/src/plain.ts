/**
 * The newsletter route written the plain way: raw bindings, entitlement checked by hand. This is
 * the "before" that the flow version in `processors.ts` and `newsletter.ts` is measured against,
 * for ceremony and for runtime cost. It is also what untouched code looks like while another
 * route is converted.
 */
import * as v from "valibot";
import { DraftSchema, EDITION_URL, EditionSchema, MAILER_URL, userSubject } from "./draft.ts";
import type { Draft, Edition } from "./draft.ts";
import { isEntitled } from "./grants.ts";

// ceremony:plain:compose:start
function compose(email: string, locale: string, edition: Edition): Draft {
  const greeting = locale.startsWith("de") ? "Neu" : "New";
  return { to: email, locale, subject: `${greeting}: ${edition.title}` };
}
// ceremony:plain:compose:end

// ceremony:plain:deliver:start
async function deliver(draft: Draft): Promise<number> {
  const response = await fetch(MAILER_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!response.ok) throw new Error(`mailer answered ${response.status}`);
  return response.status;
}
// ceremony:plain:deliver:end

/** What the plain route puts on the queue: a bare draft, marked so the consumer can tell. */
const PlainJobSchema = v.strictObject({ plain: v.literal(true), draft: DraftSchema });

/** `POST /plain/newsletter/:id`: read the user, compose, enqueue. */
// ceremony:plain:route:start
export async function plainNewsletter(env: Env, id: string): Promise<Response> {
  if (!(await isEntitled(env.DB, userSubject(id), "example/newsletter"))) {
    return new Response(null, { status: 204 });
  }
  const user = await env.DB.prepare("SELECT email, locale FROM users WHERE id = ?1 LIMIT 1")
    .bind(id)
    .first<{ email: string; locale: string }>();
  if (!user) return new Response(null, { status: 404 });
  const edition = v.parse(EditionSchema, await (await fetch(EDITION_URL)).json());
  const draft = compose(user.email, user.locale, edition);
  await env.JOBS.send({ plain: true, draft }, { contentType: "json" });
  return new Response(null, { status: 202 });
}
// ceremony:plain:route:end

/** True for a message the plain route sent. */
export function isPlainJob(body: unknown): boolean {
  return v.is(PlainJobSchema, body);
}

/** The queue consumer's half of the plain route. */
// ceremony:plain:consumer:start
export async function plainDeliver(body: unknown): Promise<void> {
  const { draft } = v.parse(PlainJobSchema, body);
  await deliver(draft);
}
// ceremony:plain:consumer:end
