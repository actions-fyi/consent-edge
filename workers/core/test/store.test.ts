/**
 * The store layer on the real local database: what the rest of core relies on.
 */
import { env } from "cloudflare:workers";
import { hashString, rootDigest } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import type { PolicyCreate, Store } from "../src/store/index.ts";
import { at, h, proofOf, stored, withdrawal } from "./support/fixtures.ts";
import { clearRecords, testStore } from "./support/harness.ts";

let store: Store;

beforeEach(async () => {
  await clearRecords();
  store = await testStore();
});

function version(number: number, more: Partial<PolicyCreate> = {}): PolicyCreate {
  return {
    app: "app-a",
    number,
    source: "served",
    locale: "en",
    root: h(String(number)),
    content: `content ${number}`,
    categories: [],
    declarations: [],
    ownSection: 1,
    tier: "editorial",
    comparedWith: null,
    comparison: {
      reasons: [],
      errors: [],
      notes: [],
      askAgain: [],
      declarations: [],
      text: "unchanged",
    },
    createdAt: at(number),
    ...more,
  };
}

const states = async (app = "app-a") =>
  (await store.listPolicies(app)).map((row) => [row.version.number, row.version.state]);

test("the store answers", async () => {
  expect(await store.ping()).toBe(true);
});

test("apps are created with defaults, replaced and listed", async () => {
  const created = await store.putApp({ id: "app-a", jwksUrl: "https://a.example/jwks.json" }, at());
  expect(created).toMatchObject({
    baseUrl: null,
    gateOrigin: null,
    validity: "P1Y",
    cspMode: "report-only",
    regionRules: null,
    variables: {},
    privacyContact: null,
  });
  const replaced = await store.putApp(
    {
      id: "app-a",
      jwksUrl: "https://a.example/keys.json",
      gateOrigin: "https://www.a.example",
      validity: "P6M",
      cspMode: "enforce",
      regionRules: ["eu-opt-in"],
      variables: { "contact.name": "A" },
      privacyContact: "sub:abc",
    },
    at(1000),
  );
  expect(replaced.createdAt).toBe(created.createdAt);
  expect(await store.getApp("app-a")).toEqual(replaced);
  await store.putApp({ id: "app-0", jwksUrl: "https://0.example/jwks.json" }, at());
  expect((await store.listApps()).map((app) => app.id)).toEqual(["app-0", "app-a"]);
  expect(await store.appHasRecords("app-a")).toBe(false);
  await store.createPolicy(version(1));
  expect(await store.appHasRecords("app-a")).toBe(true);
  expect(await store.deleteApp("app-0")).toBe(true);
  expect(await store.deleteApp("app-0")).toBe(false);
});

test("policy versions are numbered once, never change their content and move by compare and set", async () => {
  expect(await store.latestPolicy("app-a")).toBeNull();
  expect(await store.createPolicy(version(1))).toBe(true);
  // The number is taken: a second writer learns it and reads again.
  expect(await store.createPolicy(version(1, { content: "another" }))).toBe(false);
  expect((await store.getPolicy("app-a", 1))?.content).toBe("content 1");
  // Numbers are per app.
  expect(await store.createPolicy(version(1, { app: "app-b" }))).toBe(true);

  const approval = {
    variables: { "contact.name": "A" },
    approvedBy: "privacy@example.org",
    approvedAt: at(),
    effectiveAt: at(),
  };
  expect(await store.approvePolicy("app-a", 1, approval)).toBe(true);
  expect(await store.approvePolicy("app-a", 1, approval)).toBe(false);
  expect(await store.enforcePolicy("app-a", 1, at())).toBe(true);
  expect(await store.enforcePolicy("app-a", 1, at())).toBe(false);
  // A version in force is not rejected; a pending or an approved one that still waits can be.
  expect(await store.rejectPolicy("app-a", 1, "x", at())).toBe(false);
  expect((await store.policyInForce("app-a"))?.version).toMatchObject({
    number: 1,
    state: "in_force",
    variables: { "contact.name": "A" },
  });

  // A newer version supersedes the ones that still waited, not the one in force or approved.
  await store.createPolicy(version(2));
  await store.createPolicy(version(3));
  expect(await states()).toEqual([
    [3, "pending"],
    [2, "superseded"],
    [1, "in_force"],
  ]);
  await store.approvePolicy("app-a", 3, approval);
  await store.createPolicy(version(4));
  expect(await store.rejectPolicy("app-a", 4, "privacy@example.org", at())).toBe(true);
  await store.createPolicy(version(5));
  // Coming into force supersedes the version in force and earlier waiting ones, in one step.
  expect(await store.enforcePolicy("app-a", 5, at())).toBe(false);
  expect(await store.enforcePolicy("app-a", 3, at())).toBe(true);
  expect(await states()).toEqual([
    [5, "pending"],
    [4, "rejected"],
    [3, "in_force"],
    [2, "superseded"],
    [1, "superseded"],
  ]);
  const first = await store.getPolicy("app-a", 1);
  expect(first?.inForceAt).not.toBeNull();
  expect(first?.supersededAt).not.toBeNull();
  expect(await states("app-b")).toEqual([[1, "pending"]]);

  expect(await store.markAnnounced("app-a", 3, at())).toBe(true);
  expect(await store.markAnnounced("app-a", 3, at())).toBe(false);
  await store.clearAnnounced("app-a", 3);
  expect(
    (await store.findPolicies({ unannounced: true })).map((row) => row.version.number),
  ).toEqual([3]);
  expect((await store.findPolicies({ state: "pending" })).map((row) => row.version.app)).toEqual([
    "app-a",
    "app-b",
  ]);
});

test("proofs are kept by app and record, once, and removed per party", async () => {
  const proof = proofOf();
  const record = {
    app: "app-a",
    event: h("a"),
    subject: "person:app-a/1",
    proof,
    receipt: "r1",
    createdAt: at(),
  };
  await store.putProof(record);
  await store.putProof({ ...record, receipt: "r2" });
  await store.putProof({ ...record, event: h("b") });
  await store.putProof({ ...record, event: h("c"), subject: "person:app-a/2" });
  expect((await store.getProof("app-a", h("a")))?.receipt).toBe("r1");
  expect(await store.getProof("app-b", h("a"))).toBeNull();
  expect(await store.proofsOf("app-a", [h("a"), h("c"), h("d")])).toEqual(
    new Set([h("a"), h("c")]),
  );
  expect(await store.deleteProofs("app-b", "person:app-a/1")).toBe(0);
  expect(await store.deleteProofs("app-a", "person:app-a/1")).toBe(2);
  expect(await store.getProof("app-a", h("a"))).toBeNull();
  expect(await store.getProof("app-a", h("c"))).not.toBeNull();
});

test("deployment settings: the privacy contact, variables and rights sections", async () => {
  expect(await store.getSetting("privacy_contact")).toBeNull();
  await store.putSetting("privacy_contact", "privacy@example.org", at());
  await store.putSetting("variables", { "contact.name": "A" }, at());
  await store.putSetting("variables", { "contact.name": "B" }, at());
  expect(await store.getSetting("privacy_contact")).toBe("privacy@example.org");
  expect(await store.getSetting("variables")).toEqual({ "contact.name": "B" });
});

test("an empty store has an empty log and empty digests", async () => {
  expect(await store.logHead()).toMatchObject({ seq: 0 });
  const buckets = await store.bucketDigests("app-a");
  expect(buckets).toHaveLength(256);
  expect(new Set(buckets)).toEqual(new Set([await hashString("")]));
  expect(await rootDigest(buckets)).toBe(
    "sha256:9166145287acc1d78ecd4799d341106e83e43643f3a3e583f3c953d09c8276eb",
  );
  expect(await store.verifyLog()).toMatchObject({ ok: true, checked: 0, complete: true });
});

test("lists longer than D1's parameter limit are passed as one value", async () => {
  const events = await Promise.all(
    Array.from({ length: 150 }, (_unused, index) =>
      stored(withdrawal("app-a", `person:app-a/u${index}`, ["newsletter"], "app")),
    ),
  );
  const result = await store.appendEvents("app-a", events, { receivedAt: at() });
  expect(result.outcomes.every((outcome) => outcome === "stored")).toBe(true);
  expect(result.head.seq).toBe(150);
  expect(
    await store.proofsOf(
      "app-a",
      events.map((event) => event.id),
    ),
  ).toEqual(new Set());
  const again = await store.appendEvents("app-a", events, { receivedAt: at() });
  expect(again.outcomes.every((outcome) => outcome === "duplicate")).toBe(true);
  expect(await store.verifyLog()).toMatchObject({ ok: true, checked: 150 });
});

test("verification notices an indexed column that no longer says what the event says", async () => {
  const event = await stored(withdrawal("app-a", "person:app-a/u1", ["newsletter"], "app"));
  await store.appendEvents("app-a", [event], { receivedAt: at() });
  await env.DB.prepare("UPDATE events SET subject = 'person:app-a/u2' WHERE seq = 1").run();
  expect(await store.verifyLog()).toMatchObject({ ok: false, seq: 1, fault: "column_mismatch" });
});

test("the requests table takes a request with its deadline and status", async () => {
  const request = await store.createRequest({
    id: "req-1",
    app: "app-a",
    subject: "person:app-a/1",
    kind: "erasure",
    declaration: "newsletter",
    deadline: at(86_400_000),
    event: h("a"),
    createdAt: at(),
  });
  expect(request).toMatchObject({ status: "pending", declaration: "newsletter" });
  const moved = await store.updateRequest(
    "req-1",
    { status: "in_progress", appRequestId: "job-1", updatedAt: at() },
    ["pending"],
  );
  expect(moved?.status).toBe("in_progress");
  expect(
    await store.updateRequest("req-1", { status: "failed", updatedAt: at() }, ["pending"]),
  ).toBe(null);
  expect(await store.listRequests({ app: "app-a", open: true })).toHaveLength(1);
});
