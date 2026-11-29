import { toTimestamp } from "@consentedge/schema";
import { expect, test } from "vitest";
import {
  purposesForRoute,
  purposeStoreItems,
  routeMatches,
  StorageRefusedError,
  type RetentionContext,
  MissingCallbackError,
} from "../src/index.ts";
import {
  ACCOUNT,
  ALICE,
  BOB,
  generate,
  harness,
  NEWSLETTER,
  SUMMARIES,
} from "./support/fixtures.ts";

test("a checked write stores declared items for entitled purposes, in the real database", async () => {
  const h = await harness();
  await h.ce.sync();
  const table = `${h.prefix}app_newsletter`;
  await h.db.exec(`CREATE TABLE ${table} (user_id TEXT, email TEXT)`);
  const newsletter = h.ce.store("d1:newsletter");
  const insert = (subject: string) => (db: D1Database) =>
    db.prepare(`INSERT INTO ${table} VALUES (?, ?)`).bind(subject, "a@example.test");

  // Not entitled: nothing is written.
  await expect(
    newsletter.write({ subject: ALICE, items: ["contact.email"] }, insert(ALICE)),
  ).rejects.toMatchObject({
    name: "StorageRefusedError",
    store: "d1:newsletter",
    refusals: [{ item: "contact.email", reason: "not_entitled" }],
  });
  expect((await h.db.prepare(`SELECT * FROM ${table}`).all()).results).toEqual([]);

  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  const results = await newsletter.write(
    { subject: ALICE, items: ["contact.email"] },
    insert(ALICE),
  );
  expect(results).toHaveLength(1);
  expect((await h.db.prepare(`SELECT user_id FROM ${table}`).all()).results).toEqual([
    { user_id: ALICE },
  ]);
  // The entitlement is per subject.
  await expect(
    newsletter.write({ subject: BOB, items: ["contact.email"] }, insert(BOB)),
  ).rejects.toBeInstanceOf(StorageRefusedError);
});

test("a write is refused for undeclared stores and items", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  const never = (): never => {
    throw new Error("the statement must not be built");
  };

  expect(
    await h.ce.store("d1:unknown").check({ subject: ALICE, items: ["contact.email"] }),
  ).toEqual([{ item: "d1:unknown", reason: "store_undeclared" }]);
  // An item the store does not declare names no purpose.
  await expect(
    h.ce
      .store("d1:newsletter")
      .write({ subject: ALICE, items: ["contact.email", "contact.phone"] }, never),
  ).rejects.toMatchObject({ refusals: [{ item: "contact.phone", reason: "item_undeclared" }] });
  // A write has to say what it stores.
  await expect(
    h.ce.store("d1:newsletter").write({ subject: ALICE, items: [] }, never),
  ).rejects.toBeInstanceOf(StorageRefusedError);

  // An item that names several purposes may be stored while one of them is entitled.
  const profile = h.ce.store("d1:profile");
  expect(await profile.check({ subject: ALICE, items: ["contact.email"] })).toEqual([]);
  expect(await profile.check({ subject: ALICE, items: ["contact.email", "account.name"] })).toEqual(
    [{ item: "account.name", reason: "not_entitled" }],
  );
  // After a withdrawal the item's remaining purposes decide.
  h.clock.advance(1000);
  await h.ce.withdraw({ subject: ALICE, purpose: NEWSLETTER });
  expect(await profile.check({ subject: ALICE, items: ["contact.email"] })).toEqual([
    { item: "contact.email", reason: "not_entitled" },
  ]);
});

test("undeclared input fields are dropped for a route", async () => {
  const h = await harness();
  await h.ce.sync();
  const body = { email: "a@example.test", name: "A.", tracking_id: "x1", "contact.email": "b" };

  // /api/account is declared by the account purpose, which collects name and email.
  expect(
    await h.ce.filterInput("/api/account", body, {
      fields: { email: "contact.email", name: "account.name" },
    }),
  ).toEqual({
    value: { email: "a@example.test", name: "A.", "contact.email": "b" },
    dropped: ["tracking_id"],
  });
  // The newsletter route collects the email only.
  expect(
    await h.ce.filterInput("/api/newsletter/subscribe", body, {
      fields: { email: "contact.email", name: "account.name" },
    }),
  ).toEqual({
    value: { email: "a@example.test", "contact.email": "b" },
    dropped: ["name", "tracking_id"],
  });
  // Without a mapping a field carries the data item of its own name.
  expect(await h.ce.filterInput("/api/newsletter/subscribe", body)).toEqual({
    value: { "contact.email": "b" },
    dropped: ["email", "name", "tracking_id"],
  });
  // `share`, `use` and `store` are not `collect`: commit titles yes, the summary no.
  expect(
    await h.ce.filterInput("/api/summaries/1", { "repo.commit_titles": [], "repo.summary": "" }),
  ).toEqual({ value: { "repo.commit_titles": [] }, dropped: ["repo.summary"] });
  // A route no purpose declares collects nothing.
  expect(await h.ce.filterInput("/api/other", body)).toMatchObject({ value: {} });

  // With a subject, only entitled purposes collect.
  const forAlice = { subject: ALICE, fields: { email: "contact.email" } };
  expect(await h.ce.filterInput("/api/newsletter/subscribe", body, forAlice)).toMatchObject({
    value: {},
  });
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.filterInput("/api/newsletter/subscribe", body, forAlice)).toMatchObject({
    value: { email: "a@example.test" },
  });
});

test("the retention sweep calls the registered deletion with the cut-off of each purpose", async () => {
  const sweeps: RetentionContext[] = [];
  const h = await harness({
    retention: {
      [NEWSLETTER]: (context) => void sweeps.push(context),
      [ACCOUNT]: () => {
        throw new Error("the account purpose declares no retention");
      },
    },
  });
  // Nothing is published yet: nothing to sweep.
  expect(await h.ce.sweepRetention()).toEqual({ swept: [], failed: [], unhandled: [] });
  await h.ce.sync();

  const run = await h.ce.sweepRetention();
  expect(run).toEqual({
    swept: [NEWSLETTER],
    failed: [],
    // The first declares P90D and stores data, but nobody enforces it; the second stores data
    // and declares no retention at all.
    unhandled: [SUMMARIES, ACCOUNT],
  });
  // Said to the app at every sweep, not only in a return value nobody reads.
  expect(h.errors).toHaveLength(1);
  expect(h.errors[0]).toMatchObject({ area: "retention" });
  expect(h.errors[0]?.error).toBeInstanceOf(MissingCallbackError);
  expect(h.errors[0]?.error).toMatchObject({ callback: "retention", names: [SUMMARIES, ACCOUNT] });
  expect(sweeps).toEqual([
    {
      purpose: NEWSLETTER,
      retention: "P30D",
      olderThan: toTimestamp(h.clock.now() - 30 * 24 * 60 * 60 * 1000),
      exclusive: [{ store: "d1:newsletter", subjectKey: "user_id", items: ["contact.email"] }],
      shared: [{ store: "d1:profile", subjectKey: "user_id", items: ["contact.email"] }],
    },
  ]);
});

test("a failing retention callback is reported and the others still run", async () => {
  const swept: string[] = [];
  const h = await harness({
    retention: {
      [NEWSLETTER]: () => Promise.reject(new Error("down")),
      [SUMMARIES]: ({ purpose }) => void swept.push(purpose),
    },
  });
  await h.ce.sync();
  expect(await h.ce.sweepRetention()).toEqual({
    swept: [SUMMARIES],
    failed: [NEWSLETTER],
    unhandled: [ACCOUNT],
  });
  expect(h.errors.map((failure) => failure.area)).toEqual(["retention", "retention"]);
  expect(h.errors.map((failure) => failure.error instanceof MissingCallbackError)).toEqual([
    true,
    false,
  ]);
});

test("route patterns and store lookups", async () => {
  expect(routeMatches("/api/summaries/*", "/api/summaries/42/items")).toBe(true);
  expect(routeMatches("/api/summaries/*", "/api/summaries")).toBe(true);
  expect(routeMatches("/api/summaries/*", "/api/summaries-old")).toBe(false);
  expect(routeMatches("/api/account", "/api/account")).toBe(true);
  expect(routeMatches("/api/account", "/api/account/x")).toBe(false);
  expect(routeMatches("/api/*/export", "/api/v1.0/export")).toBe(true);
  expect(routeMatches("/api/v1.0", "/api/v1x0")).toBe(false);

  const { manifest } = await generate();
  expect(purposesForRoute(manifest, "/api/account").map((purpose) => purpose.id)).toEqual([
    ACCOUNT,
  ]);
  expect(purposesForRoute(null, "/api/account")).toEqual([]);
  expect(purposeStoreItems(manifest, ACCOUNT)).toEqual({
    exclusive: [{ store: "d1:profile", subjectKey: "user_id", items: ["account.name"] }],
    shared: [{ store: "d1:profile", subjectKey: "user_id", items: ["contact.email"] }],
  });
});
