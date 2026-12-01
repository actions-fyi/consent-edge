import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import { asParty, consentTo, RecordRefusedError, withdraw } from "../src/index.ts";
import { seal } from "../src/labelled.ts";
import { processDeletions } from "../src/deletions.ts";
import { sync } from "../src/sync.ts";
import { compose } from "./support/app.ts";
import { DAY, org, person, world, type World } from "./support/harness.ts";

const USER = seal({ email: "a@example.test", locale: "en" }, ["account"]);

async function seed(w: World, id: string): Promise<void> {
  const { DB } = env;
  await DB.batch([
    DB.prepare(
      "INSERT INTO users (id, email, created_at, digest_day, digest_since) VALUES (?, 'a@example.test', ?, 'mon', ?)",
    ).bind(id, w.clock.now, w.clock.now),
    DB.prepare("INSERT INTO drafts (user_id, subject_line, created_at) VALUES (?, 'x', 1)").bind(
      id,
    ),
    DB.prepare(
      "INSERT INTO page_views (user_id, path, seen_at) VALUES (?, '/', '2026-11-30T10:00:00.000Z')",
    ).bind(id),
  ]);
  await env.CACHE.put(
    `preview:${id}`,
    JSON.stringify({ consentedge: 0, labels: ["newsletter"], body: { to: "a", subject: "b" } }),
  );
}

async function newsletterData(id: string): Promise<Record<string, unknown>> {
  const { DB, CACHE } = env;
  return {
    user: await DB.prepare("SELECT email, digest_day FROM users WHERE id = ?").bind(id).first(),
    drafts: (await DB.prepare("SELECT 1 FROM drafts WHERE user_id = ?").bind(id).all()).results
      .length,
    views: (await DB.prepare("SELECT 1 FROM page_views WHERE user_id = ?").bind(id).all()).results
      .length,
    preview: (await CACHE.get(`preview:${id}`)) !== null,
  };
}

const KEPT = {
  user: { email: "a@example.test", digest_day: "mon" },
  drafts: 1,
  views: 1,
  preview: true,
};
const DELETED = {
  user: { email: "a@example.test", digest_day: null },
  drafts: 0,
  views: 1,
  preview: false,
};

test("a withdrawal counts at once, and the data labelled with the declaration is deleted", async () => {
  const w = await world();
  const id = w.user();
  await seed(w, id);
  await w.core.consent(person(id), ["newsletter", "performance-tracking"], {
    at: w.clock.now - DAY,
  });
  // The middleware's state says "granted" throughout: it has not heard of the withdrawal.
  const stale = await w.gate.header(w.core, person(id));
  const { value } = await w.call({ session: { user: id }, consent: stale }, async () => {
    const before = await consentTo("newsletter");
    await withdraw(["newsletter"]);
    return {
      before,
      after: await consentTo("newsletter"),
      step: await compose(USER, { title: "x" }),
    };
  });
  expect(value.before.entitled).toBe(true);
  expect(value.after).toEqual({
    declaration: "newsletter",
    entitled: false,
    reason: "consent_withdrawn",
  });
  expect(value.step).toMatchObject({ reason: "consent_withdrawn" });
  // Deleted after the response: the newsletter's data, nothing of the other declarations.
  expect(await newsletterData(id)).toEqual(DELETED);

  // A later request with the middleware's old state is refused as well.
  const later = await w.call({ session: { user: id }, consent: stale }, async () => ({
    newsletter: await consentTo("newsletter"),
    tracking: await consentTo("performance-tracking"),
  }));
  expect(later.value.newsletter.reason).toBe("consent_withdrawn");
  expect(later.value.tracking.entitled).toBe(true);

  // The party consents again on the middleware's page: its newer consent decides.
  w.clock.now += 60_000;
  await w.core.consent(person(id), ["newsletter", "performance-tracking"]);
  const again = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => consentTo("newsletter"),
  );
  expect(again.value.entitled).toBe(true);
});

test("a withdrawal that arrives from core deletes the same data", async () => {
  const w = await world();
  const [withdrawn, untouched] = [w.user(), w.user()];
  await seed(w, withdrawn);
  await seed(w, untouched);
  await w.core.consent(person(withdrawn), ["newsletter"], { at: w.clock.now - DAY });
  await w.core.consent(person(untouched), ["newsletter"], { at: w.clock.now - DAY });
  await sync(w.inst);
  expect(await newsletterData(withdrawn)).toEqual(KEPT);

  await w.core.withdrawal(person(withdrawn), ["newsletter"]);
  const run = await sync(w.inst);
  expect(run.deletions).toEqual({ done: 1, superseded: 0, failed: 0, tasks: 0 });
  expect(await newsletterData(withdrawn)).toEqual(DELETED);
  expect(await newsletterData(untouched)).toEqual(KEPT);
  // Carried out once.
  expect(await processDeletions(w.inst)).toEqual({ done: 0, superseded: 0, failed: 0, tasks: 0 });
});

test("a withdrawal that a later consent superseded deletes nothing", async () => {
  const w = await world();
  const id = w.user();
  await seed(w, id);
  await w.core.consent(person(id), ["newsletter"], { at: w.clock.now - 2 * DAY });
  await w.core.withdrawal(person(id), ["newsletter"], w.clock.now - DAY);
  await w.core.consent(person(id), ["newsletter"]);
  const run = await sync(w.inst);
  expect(run.received).toBe(3);
  expect(run.deletions).toEqual({ done: 0, superseded: 0, failed: 0, tasks: 0 });
  expect(await newsletterData(id)).toEqual(KEPT);
});

test("a deletion that fails stays owed and is tried again", async () => {
  const w = await world();
  const id = w.user();
  await seed(w, id);
  await w.core.consent(person(id), ["newsletter"], { at: w.clock.now - DAY });
  await w.core.withdrawal(person(id), ["newsletter"]);
  await env.DB.prepare("ALTER TABLE drafts RENAME TO drafts_away").run();
  try {
    const run = await sync(w.inst);
    expect(run.deletions).toEqual({ done: 0, superseded: 0, failed: 1, tasks: 0 });
    expect(w.errors.some((failure) => failure.area === "deletion")).toBe(true);
  } finally {
    await env.DB.prepare("ALTER TABLE drafts_away RENAME TO drafts").run();
  }
  expect(await processDeletions(w.inst)).toEqual({ done: 1, superseded: 0, failed: 0, tasks: 0 });
  expect(await newsletterData(id)).toEqual(DELETED);
});

test("who may withdraw what", async () => {
  const w = await world({ assumeBuildInForce: true });
  const id = w.user();
  const refusal = async (
    session: Parameters<World["call"]>[0]["session"],
    declarations: Parameters<typeof withdraw>[0],
  ): Promise<string> => {
    try {
      await w.call({ session: session ?? null }, () => withdraw(declarations));
      return "recorded";
    } catch (error) {
      if (!(error instanceof RecordRefusedError)) throw error;
      return error.code;
    }
  };
  expect(await refusal(null, ["newsletter"])).toBe("no_party");
  expect(await refusal({ user: id }, ["account"])).toBe("not_optional");
  // A person does not decide about an organisation's data, nor the reverse.
  expect(await refusal({ user: id }, ["team-directory"])).toBe("wrong_party_kind");
  expect(
    await refusal({ user: id, organisation: "acme", authority: ["consent.manage"] }, [
      "newsletter",
    ]),
  ).toBe("wrong_party_kind");
  // A member who is not an authorised representative changes nothing.
  expect(await refusal({ user: id, organisation: "acme" }, ["team-directory"])).toBe(
    "missing_authority",
  );
  expect(
    await refusal({ user: id, organisation: "acme", authority: ["data.request"] }, [
      "team-directory",
    ]),
  ).toBe("missing_authority");
  expect(
    await refusal({ user: id, organisation: "acme", authority: ["consent.manage"] }, [
      "team-directory",
    ]),
  ).toBe("recorded");
  expect(await refusal({ user: id }, ["newsletter", "performance-tracking"])).toBe("recorded");
  expect(w.core.eventsOf(org("acme")).at(-1)).toMatchObject({
    type: "withdrawn",
    subject: org("acme"),
    actor: person(id),
    declarations: ["team-directory"],
  });
});

test("an anonymous visitor withdraws without an actor", async () => {
  const w = await world();
  const device = `device:${w.user()}`;
  await w.core.consent(device, ["newsletter"]);
  const { value } = await w.call({ consent: await w.gate.header(w.core, device) }, () =>
    withdraw(["newsletter"]),
  );
  expect(value).not.toHaveProperty("actor");
  expect(value).not.toHaveProperty("authority");
  expect(w.core.events.has(value.id)).toBe(true);
});

test("background work runs for a party with asParty, under the same rules", async () => {
  const w = await world();
  const [yes, no] = [w.user(), w.user()];
  await w.core.consent(person(yes), ["newsletter"]);
  await sync(w.inst);
  const results = await w.background(async () => ({
    yes: await asParty({ user: yes }, () => compose(USER, { title: "May" })),
    no: await asParty({ user: no }, () => compose(USER, { title: "May" })),
    bySubject: await asParty(person(yes), () => consentTo("newsletter")),
    // Without a party an optional declaration never runs.
    nobody: await compose(USER, { title: "May" }),
  }));
  expect(results.yes).toHaveProperty("labels", ["account", "newsletter"]);
  expect(results.no).toMatchObject({ reason: "consent_missing" });
  expect(results.bySubject.entitled).toBe(true);
  expect(results.nobody).toMatchObject({ reason: "consent_missing" });
});

test("a withdrawal also switches off, and deletes the data of, what depends on the declaration", async () => {
  const w = await world();
  const id = w.user();
  await seed(w, id);
  // Derived from the page statistics, kept under the declaration that depends on them.
  await env.CACHE.put(
    `habits:${id}`,
    JSON.stringify({
      consentedge: 0,
      labels: ["performance-tracking", "reading-habits"],
      body: { top: "/pricing" },
    }),
  );
  await w.core.consent(person(id), ["newsletter", "performance-tracking", "reading-habits"], {
    at: w.clock.now - DAY,
  });
  // The middleware's state lists all three throughout: it has not heard of the withdrawal.
  const stale = await w.gate.header(w.core, person(id));
  const { value } = await w.call({ session: { user: id }, consent: stale }, async () => {
    const before = await consentTo("reading-habits");
    await withdraw(["performance-tracking"]);
    return {
      before,
      tracking: await consentTo("performance-tracking"),
      habits: await consentTo("reading-habits"),
      newsletter: await consentTo("newsletter"),
    };
  });
  expect(value.before.entitled).toBe(true);
  expect(value.tracking.reason).toBe("consent_withdrawn");
  // At once, in this request: what depends on the withdrawn declaration is not entitled.
  expect(value.habits).toEqual({
    declaration: "reading-habits",
    entitled: false,
    reason: "dependency_not_entitled",
  });
  expect(value.newsletter.entitled).toBe(true);
  // Deleted: the page views, and the profile derived from them. The newsletter's data stays.
  expect(await env.CACHE.get(`habits:${id}`)).toBeNull();
  expect(await newsletterData(id)).toEqual({ ...KEPT, views: 0 });

  // And in every later request with the middleware's old state.
  const later = await w.call({ session: { user: id }, consent: stale }, () =>
    consentTo("reading-habits"),
  );
  expect(later.value.reason).toBe("dependency_not_entitled");
});
