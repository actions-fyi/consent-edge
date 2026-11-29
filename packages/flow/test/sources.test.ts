import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import * as v from "valibot";
import { defineReader, FlowError, text } from "../src/index.ts";
import { ENVELOPE_VERSION, wrap } from "../src/envelope.ts";
import { seal } from "../src/labelled.ts";
import { app, edition, jobs, profileInput, stats, users } from "../example/src/app.ts";
import { EDITION_URL, userSubject } from "../example/src/draft.ts";
import { manifest } from "../example/src/manifest.ts";
import { compose, localeCounts, profile } from "../example/src/processors.ts";
import { openFlow, raw, resetDatabase, seedUser } from "./support/setup.ts";

const ada = userSubject("ada");
const EMAIL_PURPOSES = manifest.stores[0].items["contact.email"].toSorted();
const ALL_PURPOSES = manifest.purposes.map((purpose) => purpose.id).toSorted();

beforeAll(async () => {
  await resetDatabase();
  await seedUser("ada", "ada@example.test", "de-DE");
  await seedUser("bob", "bob@example.test", "en");
});

async function rejects(run: () => unknown, code: string, message?: RegExp): Promise<void> {
  const error = await Promise.resolve()
    .then(run)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  expect(error).toBeInstanceOf(FlowError);
  expect((error as FlowError).code).toBe(code);
  if (message) expect((error as FlowError).message).toMatch(message);
}

function put(id: string, body: unknown): Request {
  return new Request(`https://example.test/users/${id}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

test("D1 source: each column is labelled from its tag and the row's subject key", async () => {
  const { flow } = openFlow();
  const user = await flow.get(users, "ada");
  expect(Object.keys(user!)).toEqual(["email", "locale"]);
  expect(raw(user!.email)).toBe("ada@example.test");
  expect(user!.email.label).toEqual({
    class: "personal",
    owner: "person",
    subjects: [ada],
    categories: ["contact.email"],
    purposes: EMAIL_PURPOSES,
    sources: ["d1:users"],
    lineage: [],
  });
  expect(user!.locale.label.purposes).toEqual(ALL_PURPOSES);
  expect(user!.locale.label.categories).toEqual(["profile.locale"]);
  expect(await flow.get(users, "nobody")).toBeUndefined();
});

test("D1 source: a list labels every row with its own subject", async () => {
  const { flow } = openFlow();
  const rows = await flow.all(users, 10);
  expect(rows.map((row) => row.email.label.subjects)).toEqual([[ada], [userSubject("bob")]]);
  expect(await flow.all(users, 1)).toHaveLength(1);
});

test("D1 definitions are checked against the manifest", () => {
  const define = (table: string, columns: Record<string, unknown>) => () =>
    app.d1("d1:users", { binding: "DB", table, columns: columns as never, subject: userSubject });
  expect(define("users", { email: text("contact.email") })).not.toThrow();
  expect(define("users; DROP TABLE users", {})).toThrow(/not a plain SQL identifier/);
  expect(define("users", { "email, id": text("contact.email") })).toThrow(/identifier/);
  expect(define("users", { phone: text("contact.phone") })).toThrow(/no item contact.phone/);
  expect(() => app.d1("d1:nope" as never, { binding: "DB", table: "t", columns: {} })).toThrow(
    /no store d1:nope/,
  );
  expect(() => app.d1("d1:users", { binding: "DB", table: "users", columns: {} })).toThrow(
    /no subject function/,
  );
});

test("a missing binding is reported by name", async () => {
  const flow = app.open({}, { entitled: () => true });
  await rejects(() => flow.get(users, "ada"), "definition_invalid", /No binding named DB/);
});

test("request body: declared fields are labelled, undeclared fields are dropped", async () => {
  const { flow } = openFlow();
  const body = await flow.body(
    profileInput,
    put("eve", { email: "eve@example.test", locale: "fr", admin: true, note: "free text" }),
    { subject: userSubject("eve") },
  );
  expect(Object.keys(body)).toEqual(["email", "locale"]);
  expect(raw(body.email)).toBe("eve@example.test");
  expect(body.email.label).toEqual({
    class: "personal",
    owner: "person",
    subjects: [userSubject("eve")],
    categories: ["contact.email"],
    // The purposes that declare `collect` on contact.email.
    purposes: EMAIL_PURPOSES,
    sources: ["request:profile"],
    lineage: [],
  });
});

test("request body: invalid input is refused without echoing it", async () => {
  const { flow } = openFlow();
  const about = { subject: userSubject("eve") };
  await rejects(
    () => flow.body(profileInput, put("eve", { email: "not-an-email", locale: "fr" }), about),
    "input_invalid",
    /^request:profile: field email does not validate$/,
  );
  await rejects(() => flow.body(profileInput, put("eve", [1]), about), "input_invalid");
  const broken = new Request("https://example.test/", { method: "PUT", body: "{" });
  await rejects(() => flow.body(profileInput, broken, about), "input_invalid", /not JSON/);
});

test("D1 sink: a body can be written to the table it is declared for, and read back", async () => {
  const { flow } = openFlow();
  const about = { subject: userSubject("eve") };
  const body = await flow.body(
    profileInput,
    put("eve", { email: "eve@example.test", locale: "fr" }),
    about,
  );
  await flow.insert(users, "eve", body);
  const stored = await env.DB.prepare("SELECT * FROM users WHERE id = 'eve'").first();
  expect(stored).toEqual({ id: "eve", email: "eve@example.test", locale: "fr" });
  await env.DB.prepare("DELETE FROM users WHERE id = 'eve'").run();
});

test("D1 sink: refuses values of another subject, of fewer purposes, or of another item", async () => {
  const { flow } = openFlow();
  const about = { subject: userSubject("eve") };
  const body = await flow.body(
    profileInput,
    put("eve", { email: "eve@example.test", locale: "fr" }),
    about,
  );
  await rejects(() => flow.insert(users, "mallory", body), "not_own_data");
  // The types refuse this too (see types.test.ts); `as never` stands in for a cast.
  const narrow = seal<string, "example/newsletter">("x@example.test", {
    ...body.email.label,
    purposes: ["example/newsletter"],
  });
  await rejects(
    () => flow.insert(users, "eve", { ...body, email: narrow as never }),
    "purpose_not_permitted",
    /d1:users column email: the value may not be used for example\/account, /,
  );
  const swapped = { email: body.locale, locale: body.locale };
  await rejects(() => flow.insert(users, "eve", swapped), "item_not_carried");
  await rejects(() => flow.insert(users, "eve", { email: "raw" } as never), "not_labelled");
  expect(
    await env.DB.prepare("SELECT id FROM users WHERE id IN ('eve', 'mallory')").first(),
  ).toBeNull();
});

test("external source: the response is labelled by the declared source", async () => {
  const { flow } = openFlow();
  const current = await flow.fetchFrom(edition, EDITION_URL);
  expect(raw(current)).toEqual({ title: "Issue 42" });
  expect(current.label).toEqual({
    class: "personal",
    owner: "person",
    subjects: [],
    categories: ["newsletter.edition"],
    purposes: ["example/newsletter"],
    sources: ["http:edition"],
    lineage: [],
  });
  await rejects(
    () => flow.fetchFrom(edition, "https://elsewhere.test/current"),
    "recipient_not_declared",
  );
  await rejects(() => flow.fetchFrom(edition, "https://edition.test/missing"), "input_invalid");
});

test("queue: a labelled value crosses as an envelope and is restored with its label", async () => {
  const { flow } = openFlow();
  const user = await flow.get(users, "ada");
  const draft = await flow.run(compose, {
    ...user!,
    edition: await flow.fetchFrom(edition, EDITION_URL),
  });
  const envelope = JSON.parse(JSON.stringify(wrap(draft!))) as Record<string, unknown>;
  expect(envelope).toEqual({
    v: ENVELOPE_VERSION,
    label: {
      class: "personal",
      owner: "person",
      subjects: [ada],
      categories: ["contact.email", "newsletter.draft", "newsletter.edition", "profile.locale"],
      purposes: ["example/newsletter"],
      sources: ["d1:users", "http:edition"],
      lineage: ["newsletter.compose"],
    },
    data: { to: "ada@example.test", locale: "de-DE", subject: "Neu: Issue 42" },
  });
  const restored = openFlow().flow.receive(jobs, envelope);
  expect(raw(restored)).toEqual(envelope["data"]);
  expect(restored.label).toEqual({
    ...(envelope["label"] as object),
    sources: ["d1:users", "http:edition", "queue:newsletter-jobs"],
  });
  expect(Object.isFrozen(restored.label)).toBe(true);
});

test("queue: data without a valid envelope is rejected", async () => {
  const { flow } = openFlow();
  const data = { to: "ada@example.test", locale: "de", subject: "s" };
  const label = {
    class: "personal",
    owner: "person",
    subjects: [ada],
    categories: ["newsletter.draft"],
    purposes: ["example/newsletter"],
    sources: ["d1:users"],
    lineage: ["newsletter.compose"],
  };
  expect(raw(flow.receive(jobs, { v: 0, label, data }))).toEqual(data);
  const refused: unknown[] = [
    data,
    null,
    "text",
    { v: 1, label, data },
    { v: 0, data },
    { v: 0, label, data, extra: true },
    { v: 0, label: { ...label, subjects: ["not a subject"] }, data },
    { v: 0, label: { ...label, class: "secret" }, data },
    { v: 0, label: { ...label, note: "free text" }, data },
    { v: 0, label, data: { ...data, to: 1 } },
  ];
  for (const body of refused) await rejects(() => flow.receive(jobs, body), "envelope_invalid");
  // The receiver's types claim example/newsletter: an envelope that does not permit it is refused.
  await rejects(
    () => flow.receive(jobs, { v: 0, label: { ...label, purposes: ["example/billing"] }, data }),
    "purpose_not_permitted",
  );
});

test("queue: a store may declare a default label for data that arrives bare", async () => {
  const legacy = app.queue("queue:newsletter-jobs", {
    binding: "JOBS",
    schema: v.strictObject({ id: v.string(), to: v.string() }),
    unlabelled: (job) => [userSubject(job.id)],
  });
  const { flow } = openFlow();
  const restored = flow.receive(legacy, { id: "ada", to: "ada@example.test" });
  expect(raw(restored)).toEqual({ id: "ada", to: "ada@example.test" });
  expect(restored.label).toEqual({
    class: "personal",
    owner: "person",
    subjects: [ada],
    categories: ["newsletter.draft"],
    purposes: ["example/newsletter"],
    sources: ["queue:newsletter-jobs"],
    lineage: [],
  });
  await rejects(() => flow.receive(legacy, { id: 1 }), "envelope_invalid");
});

test("queue sink: only a draft that permits the queue's purposes may be sent", async () => {
  const { flow } = openFlow();
  const user = await flow.get(users, "ada");
  // Type-correct: the email permits example/newsletter. But it is not a draft.
  await rejects(() => flow.send(jobs, user!.email as never), "item_not_carried");
  const own = await flow.run(profile, user!);
  await rejects(() => flow.send(jobs, own as never), "item_not_carried");
});

test("KV: the label travels in the entry's metadata", async () => {
  const { flow } = openFlow();
  const rows = await flow.all(users, 10);
  const counts = await flow.run(localeCounts, { locales: rows.map((row) => row.locale) });
  await flow.kvPut(stats, "test:locales", counts!);
  const entry = await env.STATS.getWithMetadata("test:locales", "json");
  expect(entry.value).toEqual({ "de-DE": 1, en: 1 });
  expect(entry.metadata).toEqual({ v: 0, label: JSON.parse(JSON.stringify(counts!.label)) });
  const restored = await openFlow().flow.kvGet(stats, "test:locales");
  expect(raw(restored)).toEqual({ "de-DE": 1, en: 1 });
  expect(restored!.label).toMatchObject({
    class: "confidential",
    subjects: { cohort: "stats.locales", size: 2 },
    purposes: ["example/usage-stats"],
    sources: ["d1:users", "kv:stats"],
    lineage: ["stats.locales"],
  });
  expect(await flow.kvGet(stats, "test:missing")).toBeUndefined();
});

test("KV: an entry without a label is rejected", async () => {
  await env.STATS.put("test:bare", JSON.stringify({ en: 1 }));
  await rejects(() => openFlow().flow.kvGet(stats, "test:bare"), "envelope_invalid");
});

test("KV: a label that does not fit into 1024 bytes of metadata is refused", async () => {
  const { flow } = openFlow();
  const subjects = Array.from({ length: 40 }, (_, i) => userSubject(`user-${1000 + i}`));
  const wide = seal<Record<string, number>, "example/usage-stats">(
    { en: 40 },
    {
      class: "personal",
      owner: "person",
      subjects,
      categories: ["usage.locale_counts"],
      purposes: ["example/usage-stats"],
      sources: ["d1:users"],
      lineage: [],
    },
  );
  await rejects(() => flow.kvPut(stats, "test:wide", wide), "label_too_large", /KV allows 1024/);
  expect(await env.STATS.get("test:wide")).toBeNull();
});

test("the read-only part restores and labels, and has nothing to run or write with", async () => {
  const source = defineReader(manifest, app.config);
  const queue = source.queue("queue:newsletter-jobs", {
    binding: "JOBS",
    schema: v.looseObject({ to: v.string() }),
  });
  const reader = source.open(env);
  const user = await reader.get(users, "ada");
  expect(user!.email.label.subjects).toEqual([ada]);
  const label = {
    ...user!.email.label,
    categories: ["newsletter.draft"],
    purposes: ["example/newsletter"],
  };
  const restored = reader.receive(queue, { v: 0, label, data: { to: "ada@example.test" } });
  expect(String(restored)).toBe("[labelled]");
  for (const name of ["run", "insert", "send", "kvPut", "respond"]) {
    expect((reader as unknown as Record<string, unknown>)[name]).toBeUndefined();
  }
  expect((source as unknown as Record<string, unknown>)["processor"]).toBeUndefined();
});
