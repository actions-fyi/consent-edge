/**
 * What the app learns from core without a webhook: the policy versions in force during sync, and
 * what it tells core without being asked: the status of a data-subject request.
 */
import { hashManifest, toTimestamp } from "@consentedge/schema";
import { expect, test } from "vitest";
import {
  ACCOUNT,
  ALICE,
  APP_BASE,
  ERASES_NOTHING,
  generate,
  harness,
  POLICY,
  type Harness,
} from "./support/fixtures.ts";

const BASE = { basePath: "/consentedge" };

function deadline(h: Harness): string {
  return toTimestamp(h.clock.now() + 30 * 24 * 60 * 60 * 1000);
}

async function inForce(h: Harness, revision: number, policy = POLICY) {
  return {
    policy,
    document: "terms",
    locale: "en",
    region: "EU",
    revision,
    manifest: await hashManifest(h.generated.manifest),
    effectiveAt: toTimestamp(h.clock.now() - 1000 + revision),
    tier: "breaking" as const,
    noticeFrom: toTimestamp(h.clock.now() - 1000 + revision),
  };
}

test("a missed policy.published is caught up by the next sync", async () => {
  const h = await harness();
  // Core published the terms; the webhook never reached the app.
  h.core.policyVersions.push(await inForce(h, 1));
  expect(await h.ce.sync()).toMatchObject({ ok: true, documentsChanged: 1 });
  expect(await h.ce.decide(ALICE, ACCOUNT)).toMatchObject({
    entitled: false,
    reason: "terms_not_accepted",
  });
  expect(await h.ce.pendingPrompts(ALICE, { locale: "en", region: "EU" })).toContainEqual(
    expect.objectContaining({ kind: "acceptance", document: "terms", revision: 1, policy: POLICY }),
  );
  await h.ce.accept({ subject: ALICE, document: "terms" });
  expect(await h.ce.entitled(ALICE, ACCOUNT)).toBe(true);

  // Nothing new: nothing stored.
  expect((await h.ce.sync()).documentsChanged).toBe(0);

  // A breaking change the app was not told about: the acceptance is outdated after the sync.
  const next = `sha256:${"f".repeat(64)}` as typeof POLICY;
  h.core.policyVersions.splice(0, 1, await inForce(h, 2, next));
  expect((await h.ce.sync()).documentsChanged).toBe(1);
  expect(await h.ce.decide(ALICE, ACCOUNT)).toMatchObject({
    entitled: false,
    reason: "terms_outdated",
  });
});

test("the compiled manifest is recognised whatever commit core's copy is stamped with", async () => {
  const built = await generate();
  const h = await harness({ publish: false, generated: built });
  // CI pushed the same declarations with the commit of the merge, and core stores its members in
  // another order.
  const { v, app, purposes, ...rest } = built.manifest;
  await h.core.publish({ ...rest, purposes, app, v, commit: "4f1c2ab9" });
  await h.ce.sync();
  expect(await h.ce.status()).toMatchObject({ manifestIsCompiled: true });

  // Other declarations are not the compiled ones.
  await h.core.publish({ ...built.manifest, purposes: built.manifest.purposes.slice(1) });
  await h.ce.sync();
  expect(await h.ce.status()).toMatchObject({ manifestIsCompiled: false });
});

test("a finished request is reported to core, and again later if core was unreachable", async () => {
  const h = await harness({
    stores: {
      "d1:newsletter": ERASES_NOTHING,
      "d1:profile": ERASES_NOTHING,
      "d1:summaries": ERASES_NOTHING,
    },
  });
  await h.ce.sync();
  const handle = h.ce.handler(BASE);
  const erase = async (request: string) =>
    handle(
      await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
        request,
        subject: ALICE,
        deadline: deadline(h),
      }),
    );

  expect((await erase("req_a")).status).toBe(202);
  expect(h.core.statusReports.get("req_a")).toEqual([
    { id: "req_a", kind: "erasure", status: "completed", completedAt: toTimestamp(h.clock.now()) },
  ]);
  // Reported once: the scheduled run does not repeat it.
  await h.ce.processRequests();
  expect(h.core.statusReports.get("req_a")).toHaveLength(1);

  // Core is down while the next request is fulfilled: the request completes all the same, and
  // the report is sent when core is back.
  h.core.reachable = false;
  const done = handle(
    await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
      request: "req_b",
      subject: ALICE,
      deadline: deadline(h),
    }),
  );
  expect((await done).status).toBe(202);
  expect(h.core.statusReports.has("req_b")).toBe(false);
  await h.ce.processRequests();
  expect(h.core.statusReports.has("req_b")).toBe(false);
  h.core.reachable = true;
  await h.ce.processRequests();
  expect(h.core.statusReports.get("req_b")).toEqual([
    expect.objectContaining({ id: "req_b", status: "completed" }),
  ]);

  // A request core does not know is not reported for ever.
  h.core.unknownRequests.add("req_c");
  await erase("req_c");
  const calls = h.core.callCount;
  await h.ce.processRequests();
  expect(h.core.callCount).toBe(calls);
});
