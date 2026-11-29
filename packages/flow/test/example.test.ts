import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, test, vi } from "vitest";
import worker from "../example/src/index.ts";
import { grant, lineageOf, resetDatabase, seedUser } from "./support/setup.ts";

const NEWSLETTER = "example/newsletter";

beforeAll(async () => {
  await resetDatabase();
  await seedUser("ada", "ada@example.test", "de-DE");
  await seedUser("bob", "bob@example.test", "en");
  await seedUser("cy", "cy@example.test", "en");
  await grant("ada", NEWSLETTER, "example/account", "example/usage-stats");
  await grant("bob", "example/usage-stats");
});

function call(method: string, path: string, body?: unknown): Promise<Response> {
  return exports.default.fetch(
    new Request(`https://example.test${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

async function consume(body: unknown): Promise<{ acked: string[]; retried: string[] }> {
  const batch = createMessageBatch("flow-example-newsletter", [
    { id: "m1", timestamp: new Date(), attempts: 1, body },
  ]);
  const ctx = createExecutionContext();
  await worker.queue(batch as never, env);
  const result = await getQueueResult(batch, ctx);
  return {
    acked: result.explicitAcks,
    retried: result.retryMessages.map((message) => message.msgId),
  };
}

test("the converted route: D1 read, compose, queue hop, deliver, outbound request", async () => {
  expect((await call("POST", "/newsletter/ada")).status).toBe(202);
  // The message travels through the real local queue to the Worker's own consumer, which
  // restores the label, runs step two and posts the draft to the local mailer handler. The
  // handler answers 202 only to a well-formed draft; anything else makes the job retry.
  await vi.waitFor(async () => expect(await lineageOf("ada")).toContain("newsletter.deliver ran"), {
    timeout: 15_000,
    interval: 100,
  });
  expect(await lineageOf("ada")).toEqual(["newsletter.compose ran", "newsletter.deliver ran"]);
  const stored = await env.DB.prepare(
    "SELECT sources FROM lineage WHERE processor = 'newsletter.deliver'",
  ).first<{ sources: string }>();
  expect(stored?.sources).toBe("d1:users,http:edition,queue:newsletter-jobs");
});

test("a user who has not consented is skipped at step one; nothing is queued", async () => {
  expect((await call("POST", "/newsletter/bob")).status).toBe(204);
  expect(await lineageOf("bob")).toEqual(["newsletter.compose skipped"]);
  expect((await call("POST", "/newsletter/nobody")).status).toBe(404);
});

test("consent withdrawn between the two steps: step two is skipped at the other end", async () => {
  await grant("cy", NEWSLETTER);
  const label = {
    class: "personal",
    owner: "person",
    subjects: ["person:example/cy"],
    categories: ["contact.email", "newsletter.draft"],
    purposes: [NEWSLETTER],
    sources: ["d1:users"],
    lineage: ["newsletter.compose"],
  };
  const data = { to: "cy@example.test", locale: "de", subject: "Neu: Issue 42" };
  await env.DB.prepare("DELETE FROM grants WHERE subject = 'person:example/cy'").run();
  expect(await consume({ v: 0, label, data })).toEqual({ acked: ["m1"], retried: [] });
  expect(await lineageOf("cy")).toEqual(["newsletter.deliver skipped"]);
});

test("the consumer drops refused envelopes and retries failed deliveries", async () => {
  // Not an envelope: refused for good, so acknowledged.
  expect(await consume({ to: "ada@example.test" })).toEqual({ acked: ["m1"], retried: [] });
  // A valid envelope whose draft the mailer refuses (wrong subject line): retried.
  const label = {
    class: "personal",
    owner: "person",
    subjects: ["person:example/ada"],
    categories: ["newsletter.draft"],
    purposes: [NEWSLETTER],
    sources: ["d1:users"],
    lineage: ["newsletter.compose"],
  };
  const data = { to: "ada@example.test", locale: "de", subject: "something else" };
  expect(await consume({ v: 0, label, data })).toEqual({ acked: [], retried: ["m1"] });
});

test("PUT /users/:id: request body in, D1 out", async () => {
  const response = await call("PUT", "/users/dee", {
    email: "dee@example.test",
    locale: "fr",
    x: 1,
  });
  expect(response.status).toBe(204);
  expect(await env.DB.prepare("SELECT * FROM users WHERE id = 'dee'").first()).toEqual({
    id: "dee",
    email: "dee@example.test",
    locale: "fr",
  });
  const invalid = await call("PUT", "/users/dee", { email: "nope", locale: "fr" });
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ code: "input_invalid" });
  await env.DB.prepare("DELETE FROM users WHERE id = 'dee'").run();
});

test("GET /me/:id: the response carries the requesting subject's own data", async () => {
  const response = await call("GET", "/me/ada");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ email: "ada@example.test", locale: "de-DE" });
  // bob is not entitled to example/account in this fixture.
  expect((await call("GET", "/me/bob")).status).toBe(403);
});

test("POST /stats: list input, lowering processor, KV sink; unentitled users are left out", async () => {
  expect((await call("POST", "/stats")).status).toBe(204);
  const entry = await env.STATS.getWithMetadata<unknown, { label: object }>("locales", "json");
  expect(entry.value).toEqual({ "de-DE": 1, en: 1 });
  expect(entry.metadata?.label).toMatchObject({
    class: "confidential",
    subjects: { cohort: "stats.locales", size: 2 },
  });
  expect(await lineageOf("cy")).toContain("stats.locales skipped");
  expect(await lineageOf("bob")).toContain("stats.locales ran");
});

test("adoption: the untouched route and the plain twin keep working beside the converted ones", async () => {
  const legacy = await call("GET", "/legacy/users/ada");
  expect(await legacy.json()).toEqual({ locale: "de-DE" });
  expect((await call("POST", "/plain/newsletter/ada")).status).toBe(202);
  expect((await call("POST", "/plain/newsletter/bob")).status).toBe(204);
  const plain = {
    plain: true,
    draft: { to: "ada@example.test", locale: "de", subject: "Neu: Issue 42" },
  };
  expect(await consume(plain)).toEqual({ acked: ["m1"], retried: [] });
  expect((await call("GET", "/nowhere")).status).toBe(404);
});

test("lineage answers: which processors used this subject's data", async () => {
  const { results } = await env.DB.prepare(
    "SELECT DISTINCT processor, purpose FROM lineage WHERE subject = ?1 AND outcome = 'ran' ORDER BY processor",
  )
    .bind("person:example/ada")
    .all();
  expect(results).toEqual([
    { processor: "account.profile", purpose: "example/account" },
    { processor: "newsletter.compose", purpose: NEWSLETTER },
    { processor: "newsletter.deliver", purpose: NEWSLETTER },
    { processor: "stats.locales", purpose: "example/usage-stats" },
  ]);
});
