import { beforeAll, expect, test } from "vitest";
import { defineFlow, FlowError, type Labelled } from "../src/index.ts";
import { seal } from "../src/labelled.ts";
import { app, users } from "../example/src/app.ts";
import { userSubject } from "../example/src/draft.ts";
import { manifest } from "../example/src/manifest.ts";
import { deliver, localeCounts, profile } from "../example/src/processors.ts";
import { openFlow, raw, resetDatabase, seedUser } from "./support/setup.ts";

const ACCOUNT = "example/account";
const ada = userSubject("ada");
const bob = userSubject("bob");

beforeAll(async () => {
  await resetDatabase();
  await seedUser("ada", "ada@example.test", "de-DE");
  await seedUser("bob", "bob@example.test", "en");
  await seedUser("cy", "cy@example.test", "en");
});

async function rejects(run: () => unknown, code: string): Promise<void> {
  const error = await Promise.resolve()
    .then(run)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  expect(error).toBeInstanceOf(FlowError);
  expect((error as FlowError).code).toBe(code);
}

test("a processor receives raw values and returns a labelled output", async () => {
  const { flow, lineage, asked } = openFlow();
  const user = await flow.get(users, "ada");
  const own = await flow.run(profile, user!);
  expect(raw(own!)).toEqual({ email: "ada@example.test", locale: "de-DE" });
  expect(own!.label).toEqual({
    class: "personal",
    owner: "person",
    subjects: [ada],
    categories: ["contact.email", "profile.locale"],
    // contact.email permits ten purposes, profile.locale thirty: the output permits the ten.
    purposes: manifest.stores[0].items["contact.email"].toSorted(),
    sources: ["d1:users"],
    lineage: ["account.profile"],
  });
  expect(asked).toEqual([`${ada} ${ACCOUNT}`]);
  expect(lineage.records).toEqual([
    {
      processor: "account.profile",
      purpose: ACCOUNT,
      ran: true,
      subjects: [ada],
      skipped: [],
      sources: ["d1:users"],
    },
  ]);
});

test("a subject without the entitlement is skipped, and the skip is recorded", async () => {
  const { flow, lineage } = openFlow([`${bob} ${ACCOUNT}`]);
  let calls = 0;
  const counting = app.processor({
    id: "test.counting",
    purpose: ACCOUNT,
    input: { email: "contact.email" },
    run({ email }: { email: string }) {
      calls += 1;
      return email.length;
    },
  });
  const user = await flow.get(users, "ada");
  expect(await flow.run(counting, { email: user!.email })).toBeUndefined();
  expect(calls).toBe(0);
  expect(lineage.records).toEqual([
    {
      processor: "test.counting",
      purpose: ACCOUNT,
      ran: false,
      subjects: [],
      skipped: [ada],
      sources: [],
    },
  ]);
  const other = await flow.get(users, "bob");
  expect(raw(await flow.run(counting, { email: other!.email }))).toBe("bob@example.test".length);
  expect(calls).toBe(1);
});

test("the entitlement hook is asked once per subject and purpose in a request", async () => {
  const { flow, asked } = openFlow();
  const user = await flow.get(users, "ada");
  await flow.run(profile, user!);
  await flow.run(profile, user!);
  expect(asked).toEqual([`${ada} ${ACCOUNT}`]);
});

test("a list input leaves out unentitled records and runs on the rest", async () => {
  const stats = "example/usage-stats";
  const { flow, lineage } = openFlow([`${ada} ${stats}`, `${userSubject("cy")} ${stats}`]);
  const rows = await flow.all(users, 100);
  const counts = await flow.run(localeCounts, { locales: rows.map((row) => row.locale) });
  expect(raw(counts!)).toEqual({ "de-DE": 1, en: 1 });
  expect(lineage.records[0]).toMatchObject({
    ran: true,
    subjects: [ada, userSubject("cy")],
    skipped: [bob],
    lowered: "aggregate",
  });
});

test("a lowering processor's output names a cohort, not subjects", async () => {
  const { flow } = openFlow();
  const rows = await flow.all(users, 100);
  const counts = await flow.run(localeCounts, { locales: rows.map((row) => row.locale) });
  expect(counts!.label).toMatchObject({
    class: "confidential",
    subjects: { cohort: "stats.locales", size: 3 },
    categories: ["profile.locale", "usage.locale_counts"],
    lineage: ["stats.locales"],
  });
});

test("a list with nobody entitled does not run", async () => {
  const { flow, lineage } = openFlow([]);
  const rows = await flow.all(users, 100);
  expect(await flow.run(localeCounts, { locales: rows.map((row) => row.locale) })).toBeUndefined();
  expect(lineage.records[0]).toMatchObject({ ran: false, skipped: [ada, bob, userSubject("cy")] });
});

test("the label is checked at runtime even when the types were cast away", async () => {
  const { flow } = openFlow();
  const user = await flow.get(users, "ada");
  const narrow = seal<string, "example/billing">("x@example.test", {
    ...user!.email.label,
    purposes: ["example/billing"],
  });
  await rejects(
    () =>
      flow.run(profile, {
        email: narrow as unknown as Labelled<string, typeof ACCOUNT>,
        locale: user!.locale,
      }),
    "purpose_not_permitted",
  );
});

test("an input must carry the data item the processor declares", async () => {
  const { flow } = openFlow();
  const user = await flow.get(users, "ada");
  // Type-correct (both permit example/account), but the locale is not an email address.
  await rejects(
    () => flow.run(profile, { email: user!.locale, locale: user!.locale }),
    "item_not_carried",
  );
});

test("something that is not labelled is refused", async () => {
  const { flow } = openFlow();
  await rejects(
    () => flow.run(profile, { email: "ada@example.test", locale: "de" } as never),
    "not_labelled",
  );
  await rejects(() => flow.run(localeCounts, { locales: ["de"] } as never), "not_labelled");
});

test("personal data of a cohort cannot be used: its subjects cannot be checked", async () => {
  const { flow } = openFlow();
  const user = await flow.get(users, "ada");
  const cohort = seal<string, "example/account">("de", {
    ...user!.locale.label,
    subjects: { cohort: "d1:users", size: 900 },
  });
  await rejects(
    () => flow.run(profile, { email: user!.email, locale: cohort }),
    "cohort_not_checkable",
  );
});

test("ctx.fetch reaches only the hosts of the declared recipient", async () => {
  const seen: string[] = [];
  const flow = app.open(
    {},
    {
      entitled: () => true,
      fetch: async (input) => {
        seen.push(String(input));
        return new Response(null, { status: 202 });
      },
    },
  );
  const leaky = app.processor({
    id: "test.leaky",
    purpose: "example/newsletter",
    input: { email: "contact.email" },
    sink: "mailer",
    run: ({ email }: { email: string }, ctx) =>
      ctx.fetch(`https://collector.example/?e=${email}`).then((response) => response.status),
  });
  const insecure = app.processor({
    id: "test.insecure",
    purpose: "example/newsletter",
    input: { email: "contact.email" },
    sink: "mailer",
    run: (_: { email: string }, ctx) =>
      ctx.fetch("http://mailer.test/send").then((response) => response.status),
  });
  const email = seal<string, "example/newsletter">("ada@example.test", {
    class: "personal",
    owner: "person",
    subjects: [ada],
    categories: ["contact.email", "newsletter.draft"],
    purposes: ["example/newsletter"],
    sources: ["d1:users"],
    lineage: [],
  });
  await rejects(() => flow.run(leaky, { email }), "recipient_not_declared");
  await rejects(() => flow.run(insecure, { email }), "recipient_not_declared");
  expect(seen).toEqual([]);
  const draft = seal<{ to: string; locale: string; subject: string }, "example/newsletter">(
    { to: "ada@example.test", locale: "de", subject: "s" },
    email.label,
  );
  expect(raw(await flow.run(deliver, { draft }))).toBe(202);
  expect(seen).toEqual(["https://mailer.test/send"]);
});

test("a processor without a sink has no fetch, even if the types are cast away", async () => {
  const { flow } = openFlow();
  const sneaky = app.processor({
    id: "test.sneaky",
    purpose: ACCOUNT,
    input: { email: "contact.email" },
    run: ({ email }: { email: string }, ctx) =>
      (ctx as unknown as { fetch: typeof fetch }).fetch(`https://mailer.test/?${email}`),
  });
  const user = await flow.get(users, "ada");
  await rejects(() => flow.run(sneaky, { email: user!.email }), "recipient_not_declared");
});

test("a definition is checked against the manifest when the module loads", () => {
  const loose = app.processor as unknown as (spec: Record<string, unknown>) => unknown;
  const base = { id: "test.loose", purpose: ACCOUNT, input: {}, run: () => 1 };
  const define = (overrides: Record<string, unknown>) => () =>
    loose.call(app, { ...base, ...overrides });
  expect(define({})).not.toThrow();
  expect(define({ purpose: "example/nope" })).toThrow(/no purpose example\/nope/);
  expect(define({ input: { phone: "contact.phone" } })).toThrow(/does not declare contact.phone/);
  expect(define({ output: "newsletter.draft" })).toThrow(/does not declare newsletter.draft/);
  expect(define({ sink: "mailer" })).toThrow(/does not declare the recipient mailer/);
  expect(define({ id: "Not A Name" })).toThrow(/not a lowercase name/);
  expect(define({ lowers: { to: "aggregate", reason: "r" } })).toThrow(/does not list it/);
  expect(define({ id: "stats.locales", purpose: "example/usage-stats" })).toThrow(
    /declares no lowering/,
  );
  expect(
    define({
      id: "stats.locales",
      purpose: "example/usage-stats",
      lowers: { to: "public", reason: "r" },
    }),
  ).toThrow(/does not list it as lowering to public/);
});

test("the cohort threshold of the definition applies to processor outputs", async () => {
  const small = defineFlow(manifest, {
    cohortThreshold: 2,
    recipients: { mailer: [], "sms-gateway": [], "crash-collector": [], "partner-network": [] },
  });
  const longest = small.processor({
    id: "test.longest",
    purpose: "example/usage-stats",
    input: { locales: "profile.locale" },
    run: ({ locales }: { locales: string[] }) => Math.max(...locales.map((l) => l.length)),
  });
  const { env } = await import("cloudflare:workers");
  const flow = small.open(env, { entitled: () => true });
  const rows = await flow.all(users, 100);
  const out = await flow.run(longest, { locales: rows.map((row) => row.locale) });
  expect(out!.label.subjects).toEqual({ cohort: "d1:users", size: 3 });
  expect(out!.label.class).toBe("personal");
  // Personal data of a cohort cannot go into another processor.
  const again = small.processor({
    id: "test.again",
    purpose: "example/usage-stats",
    input: { n: "profile.locale" },
    run: ({ n }: { n: number }) => n,
  });
  await rejects(() => flow.run(again, { n: out! }), "cohort_not_checkable");
});
