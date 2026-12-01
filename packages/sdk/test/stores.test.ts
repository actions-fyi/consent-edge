import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import { PROCESSED_HEADER } from "@consentedge/schema";
import {
  ConfigurationError,
  field,
  integer,
  isRefused,
  kv,
  LabelError,
  Refused,
  table,
  text,
  type Labelled,
} from "../src/index.ts";
import { reveal, seal } from "../src/labelled.ts";
import { createInstance } from "../src/instance.ts";
import { LABELS_METADATA } from "../src/stores/r2.ts";
import { sync } from "../src/sync.ts";
import {
  avatars,
  compose,
  drafts,
  editions,
  jobs,
  Mailer,
  previews,
  users,
  type Draft,
} from "./support/app.ts";
import { build } from "./support/consentedge.build.ts";
import { person, world, type World } from "./support/harness.ts";

async function seedUser(w: World, id: string, digestDay: string | null = null): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO users (id, email, locale, created_at, digest_day) VALUES (?, ?, 'en', ?, ?)",
  )
    .bind(id, `${id}@example.test`, w.clock.now, digestDay)
    .run();
}

async function signedIn(w: World, id: string, granted?: readonly string[]) {
  if (granted) await w.core.consent(person(id), granted);
  return { session: { user: id }, consent: await w.gate.header(w.core, person(id)) };
}

test("a read labels each row with the declarations of the columns read", async () => {
  const w = await world();
  const id = w.user();
  await seedUser(w, id, "mon");
  const { value } = await w.call(await signedIn(w, id), async () => ({
    account: await users.first(["email", "locale"], { id }),
    mixed: await users.select(["email", "digest_day"], { id }),
    none: await users.first(["email"], { id: "nobody" }),
    ordered: await users.select(["id"], {}, { orderBy: "created_at", descending: true, limit: 1 }),
  }));
  expect(value.account?.labels).toEqual(["account"]);
  expect(reveal(value.account as Labelled<unknown>)).toEqual({
    email: `${id}@example.test`,
    locale: "en",
  });
  expect(value.mixed.map((row) => row.labels)).toEqual([["account", "newsletter"]]);
  expect(value.none).toBeNull();
  expect(value.ordered).toHaveLength(1);
});

test("a write checks the party's consent for the declaration of every column", async () => {
  const w = await world();
  const id = w.user();
  await seedUser(w, id);
  const day = seal("tue", ["newsletter"]);
  const refused = await w.call(await signedIn(w, id), () =>
    users.update({ id }, { digest_day: day, digest_since: w.clock.now }),
  );
  expect(refused.value).toMatchObject({ declaration: "newsletter", reason: "consent_missing" });
  expect(refused.response.headers.get(PROCESSED_HEADER)).toBe("");
  const untouched = await env.DB.prepare("SELECT digest_day FROM users WHERE id = ?")
    .bind(id)
    .first();
  expect(untouched).toEqual({ digest_day: null });

  const written = await w.call(await signedIn(w, id, ["newsletter"]), () =>
    users.update({ id }, { digest_day: day, digest_since: w.clock.now }),
  );
  expect(written.value).toEqual({ changes: 1 });
  expect(written.response.headers.get(PROCESSED_HEADER)).toBe("newsletter");
  const row = await env.DB.prepare("SELECT digest_day FROM users WHERE id = ?").bind(id).first();
  expect(row).toEqual({ digest_day: "tue" });
});

test("a write refuses data whose labels the column's declaration does not reach", async () => {
  const w = await world();
  const id = w.user();
  await seedUser(w, id);
  const input = await signedIn(w, id, ["newsletter", "performance-tracking"]);
  // Newsletter data in an account column: account does not depend on newsletter.
  const draft = seal("draft text", ["newsletter"]);
  await expect(
    w.call(input, () =>
      users.update(
        { id },
        // @ts-expect-error a newsletter value does not fit an account column
        { email: draft },
      ),
    ),
  ).rejects.toMatchObject({ violation: "outside_reach", declarations: ["newsletter"] });
  // Account data in a newsletter column: newsletter depends on account.
  const email = seal("a@example.test", ["account"]);
  const ok = await w.call(input, () => users.update({ id }, { digest_day: email }));
  expect(ok.value).toEqual({ changes: 1 });
});

test("insert, replace, part of a labelled value, delete", async () => {
  const w = await world();
  const id = w.user();
  const input = await signedIn(w, id);
  const signup = seal({ id, email: "new@example.test" }, ["account"]);
  const inserted = await w.call(input, () =>
    users.insert({
      id: field(signup, "id"),
      email: field(signup, "email"),
      created_at: w.clock.now,
    }),
  );
  expect(inserted.value).toEqual({ changes: 1 });
  const replaced = await w.call(input, () =>
    users.insert({ id, email: "newer@example.test", created_at: w.clock.now }, { replace: true }),
  );
  expect(replaced.value).toEqual({ changes: 1 });
  const row = await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(id).first();
  expect(row).toEqual({ email: "newer@example.test" });

  // A labelled value may name the rows to look for.
  const found = await w.call(input, () => users.first(["email"], { id: field(signup, "id") }));
  expect(found.value).not.toBeNull();

  const deleted = await w.call(input, () => users.delete({ id }));
  expect(deleted.value).toEqual({ changes: 1 });
});

test("a refusal handed to a write is the write's answer", async () => {
  const w = await world();
  const id = w.user();
  const refusal = new Refused("newsletter", "consent_missing");
  const { value } = await w.call(await signedIn(w, id), async () => ({
    table: await drafts.insert({ user_id: id, subject_line: refusal, created_at: 1 }),
    kv: await previews.put(id, refusal),
    queue: await jobs.send(refusal),
  }));
  expect(value).toEqual({ table: refusal, kv: refusal, queue: refusal });
  expect(
    await env.DB.prepare("SELECT 1 FROM drafts WHERE user_id = ?").bind(id).first(),
  ).toBeNull();
});

test("a store that is not listed cannot be used: deletion would not know it", async () => {
  const w = await world();
  const unlisted = table("DB", "users", {
    subject: { column: "id", kind: "person" },
    age: { account: { column: "created_at", unit: "ms" } },
    columns: { id: text("account", "not null"), created_at: integer("account", "not null") },
  });
  await expect(w.call({}, () => unlisted.select(["id"]))).rejects.toMatchObject({
    violation: "unregistered_store",
  });
});

test("a store's definition is checked against the build", () => {
  const options = {
    build,
    db: env.DB,
    coreUrl: "https://core.test",
    signingKey: "{}",
    siteOrigin: "https://www.example.test",
    session: () => null,
  };
  const instance = (stores: unknown[]): unknown =>
    createInstance({ ...options, stores: stores as never }, {});
  // A declaration with a retention needs to know how old its data is.
  expect(() =>
    instance([
      table("DB", "a", {
        subject: { column: "id", kind: "person" },
        columns: { id: text("account", "not null") },
      }),
    ]),
  ).toThrow(/needs an age column/);
  // A column that cannot be set to NULL could not be erased on its own.
  expect(() =>
    instance([
      table("DB", "b", {
        subject: { column: "id", kind: "person" },
        age: { account: { column: "t", unit: "ms" }, newsletter: { column: "t", unit: "ms" } },
        columns: { id: text("account", "not null"), topic: text("newsletter", "not null") },
      }),
    ]),
  ).toThrow(/could not be erased/);
  expect(() => instance([users, users])).toThrow(/listed twice/);
  expect(() => instance([{ id: "fake" }])).toThrow(ConfigurationError);
  expect(() =>
    instance([kv("CACHE", { declaration: "no-such" as "account", prefix: "x:", subject: null })]),
  ).toThrow(/declaration the build lacks/);
  // Names go into SQL as they are, so their form is checked.
  expect(() =>
    table("DB", "users; DROP TABLE users", {
      subject: { column: "id", kind: "person" },
      columns: { id: text("account") },
    }),
  ).toThrow(ConfigurationError);
  expect(() =>
    table("DB", "users", {
      subject: { column: "id", kind: "person" },
      columns: { "id = id": text("account") },
    } as never),
  ).toThrow(ConfigurationError);
});

test("KV keeps a value with its labels, and expires it with the declaration's retention", async () => {
  const w = await world();
  const id = w.user();
  const input = await signedIn(w, id, ["newsletter"]);
  const user = seal({ email: "a@example.test", locale: "en" }, ["account"]);
  const { value } = await w.call(input, async () => {
    await editions.put("current", { title: "May" });
    const edition = await editions.get("current");
    if (!edition) throw new Error("no edition");
    const draft = await compose(user, edition);
    const written = await previews.put(`${id}:latest`, draft);
    return {
      edition,
      written,
      read: await previews.get(`${id}:latest`),
      none: await previews.get(id),
    };
  });
  expect(value.edition.labels).toEqual(["catalogue"]);
  expect(value.written).toEqual({ changes: 1 });
  expect(value.read?.labels).toEqual(["account", "catalogue", "newsletter"]);
  expect(reveal(value.read as Labelled<Draft>)).toEqual({
    to: "a@example.test",
    subject: "New: May",
  });
  expect(value.none).toBeNull();

  const stored = await env.CACHE.getWithMetadata(`preview:${id}:latest`);
  expect(JSON.parse(stored.value ?? "")).toEqual({
    consentedge: 0,
    labels: ["account", "catalogue", "newsletter"],
    body: { to: "a@example.test", subject: "New: May" },
  });
  // newsletter is kept for P90D; the catalogue has no retention.
  const listed = await env.CACHE.list({ prefix: `preview:${id}` });
  const expiration = listed.keys[0]?.expiration ?? 0;
  expect(Math.abs(expiration - (Date.now() / 1000 + 90 * 86400))).toBeLessThan(120);
  expect((await env.CACHE.list({ prefix: "edition:current" })).keys[0]?.expiration).toBeUndefined();
});

test("KV refuses a write without consent and a value that was not written through the SDK", async () => {
  const w = await world();
  const id = w.user();
  const input = await signedIn(w, id);
  const refused = await w.call(input, () => previews.put(id, { to: "x", subject: "y" }));
  expect(isRefused(refused.value)).toBe(true);
  expect(await env.CACHE.get(`preview:${id}`)).toBeNull();

  await env.CACHE.put(`preview:${id}`, JSON.stringify({ to: "x", subject: "y" }));
  await expect(w.call(input, () => previews.get(id))).rejects.toMatchObject({
    violation: "invalid_envelope",
  });
  // An envelope with a label the store's declaration does not reach is no better.
  await env.CACHE.put(
    `edition:forged`,
    JSON.stringify({ consentedge: 0, labels: ["newsletter"], body: { title: "x" } }),
  );
  await expect(w.call(input, () => editions.get("forged"))).rejects.toBeInstanceOf(LabelError);
});

test("R2 keeps an object with its labels in the metadata", async () => {
  const w = await world();
  const id = w.user();
  const input = await signedIn(w, id);
  const image = seal(new TextEncoder().encode("png").buffer as ArrayBuffer, ["account"]);
  const { value } = await w.call(input, async () => ({
    written: await avatars.put(`${id}:small`, image, { contentType: "image/png" }),
    read: await avatars.get(`${id}:small`),
    none: await avatars.get(`${id}:large`),
  }));
  expect(value.written).toEqual({ changes: 1 });
  expect(value.read?.labels).toEqual(["account"]);
  expect(new TextDecoder().decode(reveal(value.read as Labelled<ArrayBuffer>))).toBe("png");
  expect(value.none).toBeNull();
  const head = await env.FILES.head(`avatar/${id}:small`);
  expect(head?.customMetadata).toEqual({ [LABELS_METADATA]: "account" });
  expect(head?.httpMetadata?.contentType).toBe("image/png");

  await env.FILES.put(`avatar/${id}:raw`, "bytes");
  await expect(w.call(input, () => avatars.get(`${id}:raw`))).rejects.toMatchObject({
    violation: "invalid_envelope",
  });
  await w.call(input, () => avatars.delete(`${id}:small`));
  expect(await env.FILES.head(`avatar/${id}:small`)).toBeNull();
});

async function seenOnQueue(to: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const { results } = await env.DB.prepare("SELECT body FROM queue_seen").all<{
        body: string;
      }>();
      const found = results
        .map((row) => JSON.parse(row.body) as { body?: { to?: string } })
        .find((message) => message.body?.to === to);
      if (found) return found;
    } catch {
      // The consumer has not created its table yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The message did not arrive");
}

test("a queue message travels with its labels and its party, and is handled for that party", async () => {
  const w = await world({ assumeBuildInForce: true });
  const id = w.user();
  const input = await signedIn(w, id, ["newsletter"]);
  const user = seal({ email: `${id}@example.test`, locale: "en" }, ["account"]);
  const sent = await w.call(input, async () => jobs.send(await compose(user, { title: "May" })));
  expect(sent.value).toEqual({ changes: 1 });

  // The message went through the real queue to the test Worker's consumer.
  const message = await seenOnQueue(`${id}@example.test`);
  expect(message).toEqual({
    consentedge: 0,
    labels: ["account", "newsletter"],
    body: { to: `${id}@example.test`, subject: "New: May" },
    party: {
      subject: person(id),
      actor: person(id),
      authority: ["consent.manage", "data.request"],
    },
    region: "DE",
    gpc: false,
    // The reference of the party's holding at the queue, while the message is in transit.
    ref: expect.any(String),
  });

  // The consumer has no request and no consent header: the app's own records decide. They do
  // not hold the consent yet, so the delivery is refused.
  const before = await w.background(() =>
    jobs.receive({ body: message }, (draft) => new Mailer().deliver(draft)),
  );
  expect(before).toMatchObject({ declaration: "newsletter", reason: "consent_missing" });
  expect(w.outbound).toEqual([]);

  // Once the records have arrived, the same message is delivered.
  await sync(w.inst);
  const after = await w.background(() =>
    jobs.receive({ body: message }, async (draft) => {
      expect(draft.labels).toEqual(["account", "newsletter"]);
      return new Mailer().deliver(draft);
    }),
  );
  expect(isRefused(after)).toBe(false);
  expect(w.outbound).toHaveLength(1);

  // A message that was not sent through the SDK is not handled.
  await expect(
    w.background(() => jobs.receive({ body: { to: "x", subject: "y" } }, () => "handled")),
  ).rejects.toMatchObject({ violation: "invalid_envelope" });
  await expect(
    w.background(() => jobs.receive({ body: { ...message, body: { to: 1 } } }, () => "handled")),
  ).rejects.toMatchObject({ name: "InputError" });
});

test("a queue refuses to send without consent", async () => {
  const w = await world();
  const id = w.user();
  const { value } = await w.call(await signedIn(w, id), () =>
    jobs.send({ to: "a@example.test", subject: "x" }),
  );
  expect(value).toMatchObject({ declaration: "newsletter", reason: "consent_missing" });
});
