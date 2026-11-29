import {
  buildPath,
  ManifestSubmitResponseSchema,
  PolicyPublishedWebhookSchema,
  problemCode,
  ROUTES,
} from "@consentedge/schema";
import type { EntitlementsResponse, ManifestCurrentResponse, Problem } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import { granted } from "./support/fixtures.ts";
import {
  adminToken,
  callAdmin,
  callJson,
  clearRecords,
  controlApp,
  OTHER_ADMIN,
  PRIVACY_CONTACT,
  testStore,
  waitForReceived,
} from "./support/harness.ts";
import { registerFullApp, schedule, setUp, submission, submit } from "./support/policy.ts";

const APP = "app-flow";
const PERSON = `person:${APP}/u1`;

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerFullApp(APP);
  await setUp({ "controller.name": "Example GmbH" });
});

async function entitlements(): Promise<EntitlementsResponse> {
  const { body } = await callJson<EntitlementsResponse>(
    buildPath(ROUTES.entitlements, {}, { subject: PERSON }),
    { as: APP },
  );
  return body;
}

function decision(response: EntitlementsResponse, name: string) {
  return response.decisions.find((d) => d.purpose === `${APP}/${name}`);
}

test("a policy change travels from CI to pending, approved, published, webhook and entitlements", async () => {
  // 1. CI submits the first manifest. Nothing is in force yet.
  const first = await submission(
    APP,
    [
      {
        name: "newsletter",
        instrument: "consent",
        text: "{{controller.name}} sends a newsletter.",
      },
      { name: "invoices", instrument: "legal_obligation", text: "We keep invoices." },
    ],
    "additive",
  );
  const submitted = await submit(APP, first);
  expect(submitted.status).toBe(201);
  expect(v.is(ManifestSubmitResponseSchema, submitted.body)).toBe(true);
  expect(submitted.body.tier).toEqual({ declared: "additive", minimum: "additive" });
  expect(submitted.body.policyVersions).toHaveLength(1);
  const [notice] = submitted.body.policyVersions;
  expect(notice).toMatchObject({ state: "pending", revision: 1 });
  expect(notice?.version).toMatchObject({ document: "privacy_notice", locale: "en", region: "EU" });
  expect(notice?.version.manifest).toBe(submitted.body.manifest);
  expect((await entitlements()).manifest).toBeNull();

  // 2. Approval is the privacy contact's alone.
  const id = notice?.id ?? "";
  const path = buildPath(ROUTES.policyVersionApprove, { id });
  const refused = await callAdmin<Problem & { code: string }>(
    `/policy-versions/${encodeURIComponent(id)}/approve`,
    { method: "POST", email: OTHER_ADMIN },
  );
  expect(refused.status).toBe(403);
  expect(refused.body.code).toBe("not_privacy_contact");
  const approved = await callJson<{ state: string; approvedAt: string }>(path, {
    method: "POST",
    body: {},
    headers: { "cf-access-jwt-assertion": await adminToken() },
  });
  expect(approved.status).toBe(200);
  expect(approved.body.state).toBe("approved");
  const row = await (await testStore()).getPolicyVersion(notice!.id);
  expect(row).toMatchObject({ state: "approved", approvedBy: PRIVACY_CONTACT });

  // 3. Before the effective date nothing is published.
  const early = await schedule(Date.parse(notice!.version.effectiveAt) - 1000);
  expect(early.published).toEqual([]);
  expect((await entitlements()).manifest).toBeNull();

  // 4. At the effective date the version is published and the manifest comes into force.
  const due = await schedule(Date.parse(notice!.version.effectiveAt));
  expect(due.published).toEqual([notice!.id]);
  const current = await callJson<ManifestCurrentResponse>(
    buildPath(ROUTES.manifestCurrent, { app: APP }),
    { as: APP },
  );
  expect(current.body.hash).toBe(submitted.body.manifest);

  // 5. The app is told, by a webhook core signed.
  const webhook = await waitForReceived(
    APP,
    (request) => request.path === "/webhooks" && request.body?.["type"] === "policy.published",
  );
  expect(webhook.signature).toBe("ok");
  expect(v.is(PolicyPublishedWebhookSchema, webhook.body)).toBe(true);
  expect(webhook.body).toMatchObject({
    policy: notice!.id,
    document: "privacy_notice",
    revision: 1,
    manifest: submitted.body.manifest,
  });

  // 6. Entitlements follow: the required purpose runs, the optional one starts switched off.
  let decided = await entitlements();
  expect(decided.manifest).toBe(submitted.body.manifest);
  expect(decision(decided, "invoices")).toMatchObject({ entitled: true });
  expect(decision(decided, "newsletter")).toMatchObject({
    entitled: false,
    reason: "purpose_disabled",
  });

  // The deployer enables it; the user consents at revision 1.
  await callAdmin("/purposes", {
    method: "PUT",
    body: { purpose: `${APP}/newsletter`, enabled: true },
  });
  await callJson("/v1/events", { as: APP, body: { events: [granted(APP, "u1")] } });
  expect(decision(await entitlements(), "newsletter")).toMatchObject({
    entitled: true,
    revision: 1,
  });

  // 7. A breaking change raises the revision. Until it is published, the grant holds.
  const second = await submission(
    APP,
    [
      {
        name: "newsletter",
        instrument: "consent",
        text: "{{controller.name}} sends a newsletter through a mail service.",
        recipients: ["mailservice"],
        revision: 2,
      },
      { name: "invoices", instrument: "legal_obligation", text: "We keep invoices." },
    ],
    "breaking",
    { commit: "5a1c2ab" },
  );
  const tooLow = await submit(APP, { ...second, tier: "additive" });
  expect(tooLow.status).toBe(422);
  expect(problemCode(tooLow.body as unknown as Problem)).toBe("tier_too_low");
  expect(tooLow.body).toMatchObject({ declared: "additive", minimum: "breaking" });

  const changed = await submit(APP, second);
  expect(changed.status).toBe(201);
  expect(changed.body.tier.minimum).toBe("breaking");
  expect(decision(await entitlements(), "newsletter")).toMatchObject({
    entitled: true,
    revision: 1,
  });

  const next = changed.body.policyVersions[0]!;
  await callAdmin(`/policy-versions/${encodeURIComponent(next.id)}/approve`, { method: "POST" });
  expect((await schedule()).published).toEqual([next.id]);

  // 8. Published: the old grant no longer counts, and the user is asked again.
  decided = await entitlements();
  expect(decided.manifest).toBe(changed.body.manifest);
  expect(decision(decided, "newsletter")).toMatchObject({
    entitled: false,
    reason: "consent_outdated",
    revision: 2,
  });
  expect(decided.prompts).toContainEqual(
    expect.objectContaining({ kind: "consent", purpose: `${APP}/newsletter`, revision: 2 }),
  );
  const published = await waitForReceived(
    APP,
    (request) =>
      request.body?.["type"] === "policy.published" && request.body["policy"] === next.id,
  );
  // The privacy notice changed with a breaking change: its revision is raised.
  expect(published.body).toMatchObject({ revision: 2 });
});
