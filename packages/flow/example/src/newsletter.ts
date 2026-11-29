/**
 * The converted routes. They receive the facade, never `env`: every value they touch is
 * labelled, and raw values exist only inside the processors.
 */
import { edition, jobs, profileInput, stats, users } from "./app.ts";
import { EDITION_URL, userSubject } from "./draft.ts";
import type { ExampleFlow } from "./open.ts";
import { compose, deliver, localeCounts, profile } from "./processors.ts";

const empty = (status: number): Response => new Response(null, { status });

/** `POST /newsletter/:id`: D1 read, step one of the chain, queue hop. */
// ceremony:flow:route:start
export async function newsletter(flow: ExampleFlow, id: string): Promise<Response> {
  const user = await flow.get(users, id);
  if (!user) return empty(404);
  const current = await flow.fetchFrom(edition, EDITION_URL);
  const draft = await flow.run(compose, { ...user, edition: current });
  if (!draft) return empty(204);
  await flow.send(jobs, draft);
  return empty(202);
}
// ceremony:flow:route:end

/** The queue consumer's half: restore the label from the envelope, step two, outbound request. */
// ceremony:flow:consumer:start
export async function deliverJob(flow: ExampleFlow, body: unknown): Promise<void> {
  const draft = flow.receive(jobs, body);
  await flow.run(deliver, { draft });
}
// ceremony:flow:consumer:end

/** `PUT /users/:id`: request body as a source, D1 as a sink. */
export async function putUser(flow: ExampleFlow, id: string, request: Request): Promise<Response> {
  const body = await flow.body(profileInput, request, { subject: userSubject(id) });
  await flow.insert(users, id, body);
  return empty(204);
}

/** `GET /me/:id`: the response as a sink. Carries the requesting subject's own data only. */
export async function me(flow: ExampleFlow, id: string): Promise<Response> {
  const user = await flow.get(users, id);
  if (!user) return empty(404);
  const own = await flow.run(profile, user);
  return own ? flow.respond(own, { subject: userSubject(id) }) : empty(403);
}

/** `POST /stats`: a list input, a lowering processor, KV as a sink. */
export async function refreshStats(flow: ExampleFlow): Promise<Response> {
  const rows = await flow.all(users, 10_000);
  const counts = await flow.run(localeCounts, { locales: rows.map((row) => row.locale) });
  if (!counts) return empty(204);
  await flow.kvPut(stats, "locales", counts);
  flow.log("stats.refreshed", { counts, subjects: counts.label.subjects });
  return empty(204);
}
