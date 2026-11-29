import { hashManifest, hashSection } from "@consentedge/schema";
import type { Hash } from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import type { Store } from "../src/store/index.ts";
import { at, documentRow, h, manifestOf, publishDocument, purpose } from "./support/fixtures.ts";
import { clearRecords, testStore } from "./support/harness.ts";

let store: Store;

beforeEach(async () => {
  await clearRecords();
  store = await testStore();
});

test("the store answers", async () => {
  expect(await store.ping()).toBe(true);
});

test("apps are created, replaced and listed", async () => {
  expect(await store.getApp("example")).toBeNull();
  const created = await store.putApp(
    { id: "example", jwksUrl: "https://example.test/.well-known/jwks.json" },
    "2026-11-28T10:00:00.000Z",
  );
  expect(created).toEqual({
    id: "example",
    jwksUrl: "https://example.test/.well-known/jwks.json",
    baseUrl: null,
    ciTrust: [],
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
  });

  const ciTrust = [
    { repository: "acme/example", ref: "refs/heads/main", environment: "production" },
  ];
  const replaced = await store.putApp(
    {
      id: "example",
      jwksUrl: "https://example.test/keys.json",
      baseUrl: "https://example.test/consentedge",
      ciTrust,
    },
    "2026-11-29T10:00:00.000Z",
  );
  expect(replaced).toEqual({
    id: "example",
    jwksUrl: "https://example.test/keys.json",
    baseUrl: "https://example.test/consentedge",
    ciTrust,
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-29T10:00:00.000Z",
  });
  expect(await store.getApp("example")).toEqual(replaced);

  await store.putApp({ id: "another", jwksUrl: "https://another.test/jwks.json" }, at());
  expect((await store.listApps()).map((app) => app.id)).toEqual(["another", "example"]);
});

test("manifests are stored by hash; the one published last is the published one", async () => {
  const first = manifestOf("example", [purpose("example", "newsletter", "consent")]);
  const second = manifestOf(
    "example",
    [purpose("example", "newsletter", "consent", 2), purpose("example", "billing", "contract")],
    "5a2b3c4",
  );
  const firstHash = await hashManifest(first);
  const secondHash = await hashManifest(second);

  await store.saveManifest({
    hash: firstHash,
    manifest: first,
    tier: "additive",
    minimumTier: "additive",
    submittedAt: "2026-11-01T00:00:00.000Z",
  });
  // Saving again, even with other metadata, changes nothing.
  await store.saveManifest({
    hash: firstHash,
    manifest: first,
    submittedAt: "2026-11-02T00:00:00.000Z",
  });
  await store.saveManifest({
    hash: secondHash,
    manifest: second,
    submittedAt: "2026-11-03T00:00:00.000Z",
  });

  expect(await store.getManifest(firstHash)).toEqual({
    hash: firstHash,
    app: "example",
    manifest: first,
    tier: "additive",
    minimumTier: "additive",
    submittedAt: "2026-11-01T00:00:00.000Z",
    publishedAt: null,
  });
  expect(await store.getManifest(h("0"))).toBeNull();
  expect(await store.getPublishedManifest("example")).toBeNull();

  expect(await store.publishManifest("example", firstHash, "2026-11-05T00:00:00.000Z")).toBe(true);
  expect((await store.getPublishedManifest("example"))?.hash).toBe(firstHash);
  expect(await store.publishManifest("example", secondHash, "2026-11-10T00:00:00.000Z")).toBe(true);
  expect(await store.getPublishedManifest("example")).toMatchObject({
    hash: secondHash,
    manifest: second,
    publishedAt: "2026-11-10T00:00:00.000Z",
  });

  // Another app cannot publish it, and an unknown hash publishes nothing.
  expect(await store.publishManifest("other", secondHash, at())).toBe(false);
  expect(await store.publishManifest("example", h("0"), at())).toBe(false);
  expect(await store.getPublishedManifest("other")).toBeNull();
});

test("every purpose an app ever declared is known, per app", async () => {
  const first = manifestOf("example", [purpose("example", "newsletter", "consent")]);
  const second = manifestOf("example", [purpose("example", "billing", "contract")], "5a2b3c4");
  await store.saveManifest({ hash: await hashManifest(first), manifest: first, submittedAt: at() });
  await store.saveManifest({
    hash: await hashManifest(second),
    manifest: second,
    submittedAt: at(),
  });

  const asked = ["example/newsletter", "example/billing", "example/unknown"];
  expect(await store.knownPurposes("example", asked)).toEqual(
    new Set(["example/newsletter", "example/billing"]),
  );
  expect(await store.knownPurposes("other", asked)).toEqual(new Set());
  expect(await store.knownPurposes("example", [])).toEqual(new Set());
});

test("sections are stored once by hash", async () => {
  const text = "We send a newsletter.";
  const hash = await hashSection(text);
  const other = await hashSection("Catalogue text.");
  await store.putSections([]);
  await store.putSections([
    { hash, text, owner: "app", app: "example", createdAt: "2026-11-01T00:00:00.000Z" },
    {
      hash: other,
      text: "Catalogue text.",
      owner: "catalogue",
      app: null,
      createdAt: "2026-11-01T00:00:00.000Z",
    },
  ]);
  await store.putSections([
    { hash, text: "changed", owner: "deployer", app: null, createdAt: "2026-11-02T00:00:00.000Z" },
  ]);
  const found = await store.getSections([hash, other, h("0")]);
  expect(found).toHaveLength(2);
  expect(found.find((section) => section.hash === hash)).toEqual({
    hash,
    text,
    owner: "app",
    app: "example",
    source: null,
    createdAt: "2026-11-01T00:00:00.000Z",
  });
  expect(found.find((section) => section.hash === other)?.app).toBeNull();
  expect(await store.getSections([])).toEqual([]);
});

test("policy versions keep their content and move through their lifecycle", async () => {
  const published = await publishDocument(store, "example", "terms", {
    effectiveAt: "2026-11-01T00:00:00.000Z",
  });
  expect(await store.getPolicyVersion(published.id)).toEqual(published);

  const pending = {
    ...(await documentRow("example", "privacy_notice", {
      effectiveAt: "2026-12-15T00:00:00.000Z",
      tier: "breaking",
      revision: 3,
    })),
    state: "pending" as const,
    approvedAt: null,
    publishedAt: null,
    announcedAt: null,
  };
  expect(await store.createPolicyVersion(pending)).toBe(true);
  expect(await store.getPolicyVersion(pending.id)).toEqual(pending);

  const approved = {
    ...pending,
    state: "approved" as const,
    approvedAt: "2026-12-01T09:00:00.000Z",
    approvedBy: "privacy@deployer.example",
  };
  // Storing a version again never changes it: the lifecycle moves by transition only.
  expect(await store.createPolicyVersion(approved)).toBe(false);
  expect(await store.getPolicyVersion(pending.id)).toEqual(pending);
  expect(
    await store.transitionPolicyVersion(pending.id, "pending", {
      state: "approved",
      approvedAt: approved.approvedAt,
      approvedBy: approved.approvedBy,
    }),
  ).toBe(true);
  expect(await store.getPolicyVersion(pending.id)).toEqual(approved);
  expect(await store.createPolicyVersion({ ...published, state: "pending" })).toBe(false);
  expect(await store.getPolicyVersion(published.id)).toEqual(published);

  expect((await store.listPolicyVersions("example")).map((row) => row.id)).toEqual([
    published.id,
    pending.id,
  ]);
  expect(await store.listPolicyVersions("example", { state: "published" })).toEqual([published]);
  expect(await store.listPolicyVersions("example", { document: "privacy_notice" })).toEqual([
    approved,
  ]);
  expect(await store.listPolicyVersions("example", { state: "rejected" })).toEqual([]);
  expect(await store.listPolicyVersions("other")).toEqual([]);
  expect(await store.getPolicyVersion(h("0"))).toBeNull();

  expect(await store.knownDocuments("example", ["terms", "privacy_notice", "data_use"])).toEqual(
    new Set(["terms", "privacy_notice"]),
  );
  expect(await store.knownDocuments("other", ["terms"])).toEqual(new Set());
});

test("deployment settings: the privacy contact and the enabled purposes", async () => {
  expect(await store.getSetting("privacy_contact")).toBeNull();
  await store.putSetting("privacy_contact", "privacy@deployer.example", at());
  await store.putSetting("privacy_contact", "dpo@deployer.example", at());
  expect(await store.getSetting("privacy_contact")).toBe("dpo@deployer.example");

  const asked = ["example/newsletter", "example/billing", "cat/vendor/analytics"];
  expect(await store.enabledPurposes(asked)).toEqual(new Set());
  await store.setPurposeEnabled("example/newsletter", true, at());
  await store.setPurposeEnabled("cat/vendor/analytics", true, at());
  await store.setPurposeEnabled("example/billing", false, at());
  expect(await store.enabledPurposes(asked)).toEqual(
    new Set(["example/newsletter", "cat/vendor/analytics"]),
  );
  await store.setPurposeEnabled("example/newsletter", false, at());
  expect(await store.enabledPurposes(asked)).toEqual(new Set(["cat/vendor/analytics"]));
  expect(await store.enabledPurposes([])).toEqual(new Set());
});

test("lists longer than D1's parameter limit are passed as one value", async () => {
  const many = Array.from({ length: 400 }, (_, i) => `example/p${i}`);
  await store.setPurposeEnabled("example/p399", true, at());
  expect(await store.enabledPurposes(many)).toEqual(new Set(["example/p399"]));
  expect(await store.knownPurposes("example", many)).toEqual(new Set());
  expect(await store.getSections(many.map((_, i) => h((i % 16).toString(16))) as Hash[])).toEqual(
    [],
  );
});

test("an empty store has an empty log and empty digests", async () => {
  expect(await store.logHead()).toEqual({ seq: 0, hash: "sha256:" + "0".repeat(64) });
  expect(await store.verifyLog()).toEqual({
    ok: true,
    checked: 0,
    head: { seq: 0, hash: "sha256:" + "0".repeat(64) },
    complete: true,
  });
  const buckets = await store.bucketDigests("example");
  expect(buckets).toHaveLength(256);
  expect(new Set(buckets)).toEqual(
    new Set(["sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"]),
  );
  expect(await store.subjectEvents("example", "person:example/1")).toEqual([]);
  expect(await store.subjectDigest("example", "person:example/1")).toBeNull();
  expect(await store.getGrants("example", "person:example/1")).toEqual([]);
  expect(
    await store.appendEvents("example", [], { receivedAt: at(), skewWindowMs: 0 }),
  ).toMatchObject({
    outcomes: [],
    attempts: 1,
  });
});

test("the requests table takes a request with its deadline and status", async () => {
  // No store methods yet: the columns are designed here, the behaviour comes with the user API.
  await env.DB.prepare(
    `INSERT INTO requests (id, app, subject, kind, purpose, status, deadline, created_at, updated_at)
     VALUES ('req_1', 'example', 'person:example/1', 'erasure', 'example/newsletter', 'pending',
             '2026-12-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z')`,
  ).run();
  const due = await env.DB.prepare(
    "SELECT id FROM requests WHERE status = 'pending' AND deadline < '2027-01-01T00:00:00.000Z'",
  ).all();
  expect(due.results).toEqual([{ id: "req_1" }]);
});
