import {
  buildPath,
  EntitlementsResponseSchema,
  JWKS_PATH,
  problemCode,
  ROUTES,
  verifyEntitlementToken,
} from "@consentedge/schema";
import type {
  EntitlementsResponse,
  EntitlementTokenResponse,
  EventInput,
  Hash,
  Jwks,
  Problem,
} from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import type { PolicyVersionRow, Store } from "../src/store/index.ts";
import {
  at,
  granted,
  manifestOf,
  publish,
  publishDocument,
  purpose,
  withdrawn,
} from "./support/fixtures.ts";
import {
  call,
  callJson,
  clearRecords,
  ORIGIN,
  registerApp,
  testStore,
  type TestApp,
} from "./support/harness.ts";

const PERSON = "person:app-a/u1";
const ORG = "org:app-a/acme";

let store: Store;
let manifestHash: Hash;
let terms: PolicyVersionRow;
let agreement: PolicyVersionRow;

beforeEach(async () => {
  await clearRecords();
  store = await testStore();
  await registerApp("app-a");
  await registerApp("app-b");
  manifestHash = await publish(store, manifestOf("app-a"));
  terms = await publishDocument(store, "app-a", "terms");
  agreement = await publishDocument(store, "app-a", "processing_agreement");
});

async function entitlements(
  subject: string,
  org?: string,
  as: TestApp = "app-a",
): Promise<EntitlementsResponse> {
  const { status, body } = await callJson<EntitlementsResponse>(
    buildPath(ROUTES.entitlements, {}, { subject, org }),
    { as },
  );
  expect(status).toBe(200);
  expect(v.is(EntitlementsResponseSchema, body)).toBe(true);
  return body;
}

async function send(...events: EventInput[]): Promise<void> {
  const { body } = await callJson<{ results: { status: string }[] }>("/v1/events", {
    as: "app-a",
    body: { events },
  });
  expect(body.results.map((result) => result.status)).toEqual(events.map(() => "stored"));
}

function accepted(subject: string, document: string, policy: Hash, revision = 1): EventInput {
  return {
    v: 0,
    type: "accepted",
    subject,
    actor: PERSON,
    authority: ["terms.accept"],
    document,
    policy,
    revision,
    occurredAt: at(-1000),
    origin: "app",
  };
}

function reasons(response: EntitlementsResponse): Record<string, string> {
  return Object.fromEntries(
    response.decisions.map((decision) => [decision.purpose.replace("app-a/", ""), decision.reason]),
  );
}

test("a new person: only what needs nothing from them is entitled", async () => {
  const response = await entitlements(PERSON);
  expect(response.subject).toBe(PERSON);
  expect(response.manifest).toBe(manifestHash);
  expect(reasons(response)).toEqual({
    newsletter: "consent_missing",
    account: "terms_not_accepted",
    analytics: "ok",
    invoices: "ok",
    hosting: "organisation_required",
  });
  expect(response.decisions.find((d) => d.purpose === "app-a/newsletter")).toEqual({
    purpose: "app-a/newsletter",
    instrument: "consent",
    revision: 1,
    entitled: false,
    reason: "consent_missing",
    party: "subject",
  });
  expect(response.prompts).toEqual([
    {
      kind: "consent",
      purpose: "app-a/newsletter",
      revision: 1,
      section: "sha256:" + "5".repeat(64),
    },
    { kind: "acceptance", document: "terms", revision: 1, policy: terms.id },
    { kind: "notice", document: "processing_agreement", policy: agreement.id },
  ]);
});

test("consent, acceptance and objection each move their own purpose", async () => {
  await send(granted("app-a", "u1"), accepted(PERSON, "terms", terms.id), {
    v: 0,
    type: "objected",
    subject: PERSON,
    actor: PERSON,
    authority: ["privacy.manage"],
    purpose: "app-a/analytics",
    revision: 1,
    occurredAt: at(-1000),
    origin: "app",
  });
  const response = await entitlements(PERSON);
  expect(reasons(response)).toEqual({
    newsletter: "ok",
    account: "ok",
    analytics: "objected",
    invoices: "ok",
    hosting: "organisation_required",
  });
  expect(response.prompts).toEqual([
    { kind: "notice", document: "processing_agreement", policy: agreement.id },
  ]);
});

test("a withdrawal ends the entitlement and does not prompt again", async () => {
  await send(granted("app-a", "u1", { occurredAt: at(-3_600_000) }), withdrawn("app-a", "u1"));
  const response = await entitlements(PERSON);
  expect(reasons(response).newsletter).toBe("consent_withdrawn");
  expect(response.prompts.filter((prompt) => prompt.kind === "consent")).toEqual([]);
});

test("a breaking change outdates grants and acceptances, and prompts again", async () => {
  await send(granted("app-a", "u1"), accepted(PERSON, "terms", terms.id));
  expect(reasons(await entitlements(PERSON))).toMatchObject({ newsletter: "ok", account: "ok" });

  // The newsletter purpose moves to revision 2, the terms to document revision 2.
  const next = manifestOf(
    "app-a",
    [purpose("app-a", "newsletter", "consent", 2), purpose("app-a", "account", "contract")],
    "5a2b3c4",
  );
  const nextHash = await publish(store, next, at(-1000));
  const terms2 = await publishDocument(store, "app-a", "terms", {
    revision: 2,
    tier: "breaking",
    effectiveAt: at(-1000),
  });

  const response = await entitlements(PERSON);
  expect(response.manifest).toBe(nextHash);
  expect(reasons(response)).toEqual({ newsletter: "consent_outdated", account: "terms_outdated" });
  expect(response.prompts).toEqual([
    {
      kind: "consent",
      purpose: "app-a/newsletter",
      revision: 2,
      section: "sha256:" + "5".repeat(64),
    },
    { kind: "acceptance", document: "terms", revision: 2, policy: terms2.id },
    { kind: "notice", document: "processing_agreement", policy: agreement.id },
  ]);

  await send(
    granted("app-a", "u1", { revision: 2, occurredAt: at(-500) }),
    accepted(PERSON, "terms", terms2.id, 2),
  );
  expect(reasons(await entitlements(PERSON))).toEqual({ newsletter: "ok", account: "ok" });
});

test("a person within an organisation needs both to hold", async () => {
  // The person consented and accepted; the organisation did neither.
  await send(granted("app-a", "u1"), accepted(PERSON, "terms", terms.id));
  let response = await entitlements(PERSON, ORG);
  expect(response.org).toBe(ORG);
  expect(reasons(response)).toEqual({
    newsletter: "consent_missing",
    account: "terms_not_accepted",
    analytics: "ok",
    invoices: "ok",
    hosting: "organisation_not_accepted",
  });
  expect(response.decisions.filter((d) => !d.entitled).map((d) => d.party)).toEqual([
    "organisation",
    "organisation",
    "organisation",
  ]);
  expect(response.prompts.map((prompt) => prompt.kind)).toEqual([
    "consent",
    "acceptance",
    "acceptance",
  ]);

  // The organisation catches up, through the same person acting for it.
  await send(
    granted("app-a", "u1", { subject: ORG, actor: PERSON }),
    accepted(ORG, "terms", terms.id),
    accepted(ORG, "processing_agreement", agreement.id),
  );
  response = await entitlements(PERSON, ORG);
  expect(response.decisions.every((decision) => decision.entitled)).toBe(true);
  // The person has not been shown the processing agreement; that is a notice, not a condition.
  expect(response.prompts).toEqual([
    { kind: "notice", document: "processing_agreement", policy: agreement.id },
  ]);

  // The organisation as the subject itself.
  expect(reasons(await entitlements(ORG))).toMatchObject({ hosting: "ok", newsletter: "ok" });
});

test("a purpose the deployment has not enabled is never entitled", async () => {
  await send(granted("app-a", "u1"));
  await store.setPurposeEnabled("app-a/newsletter", false, at());
  await store.setPurposeEnabled("app-a/invoices", false, at());
  const response = await entitlements(PERSON);
  expect(reasons(response)).toMatchObject({
    newsletter: "purpose_disabled",
    invoices: "purpose_disabled",
  });
  expect(response.prompts.filter((prompt) => prompt.kind === "consent")).toEqual([]);
});

test("only the published manifest counts", async () => {
  // A newer manifest that is stored but not in force changes nothing.
  const draft = manifestOf("app-a", [purpose("app-a", "tracking", "consent")], "9d8c7b6");
  await store.saveManifest({
    hash: ("sha256:" + "9".repeat(64)) as Hash,
    manifest: draft,
    submittedAt: at(),
  });
  await store.setPurposeEnabled("app-a/tracking", true, at());
  const response = await entitlements(PERSON);
  expect(response.manifest).toBe(manifestHash);
  expect(response.decisions.map((decision) => decision.purpose)).not.toContain("app-a/tracking");
});

test("an app without a published manifest has no decisions", async () => {
  const response = await entitlements("person:app-b/u1", undefined, "app-b");
  expect(response).toMatchObject({ manifest: null, decisions: [], prompts: [] });
});

test("notices follow announced changes and stop once the document was shown", async () => {
  const notice = (policy: Hash, offsetMs: number): EventInput => ({
    v: 0,
    type: "notice_shown",
    subject: "device:sub_1",
    document: "privacy_notice",
    policy,
    occurredAt: at(offsetMs),
    origin: "app",
  });
  const device = async () =>
    (await entitlements("device:sub_1")).prompts.filter(
      (prompt) => prompt.kind === "notice" && prompt.document === "privacy_notice",
    );

  const first = await publishDocument(store, "app-a", "privacy_notice", {
    effectiveAt: at(-86_400_000),
  });
  expect(await device()).toEqual([
    { kind: "notice", document: "privacy_notice", policy: first.id },
  ]);
  await send(notice(first.id, -80_000_000));
  expect(await device()).toEqual([]);

  // An editorial change is published without notice.
  const editorial = await publishDocument(store, "app-a", "privacy_notice", {
    tier: "editorial",
    effectiveAt: at(-40_000_000),
  });
  expect(await device()).toEqual([]);

  // An additive change is announced; the prompt names the version now in force.
  const additive = await publishDocument(store, "app-a", "privacy_notice", {
    tier: "additive",
    effectiveAt: at(-20_000_000),
  });
  expect(additive.id).not.toBe(editorial.id);
  expect(await device()).toEqual([
    { kind: "notice", document: "privacy_notice", policy: additive.id },
  ]);
  await send(notice(additive.id, -1000));
  expect(await device()).toEqual([]);
});

test("the token carries the entitled purposes and verifies against core's keys", async () => {
  await send(granted("app-a", "u1"));
  const before = Math.floor(Date.now() / 1000);
  const { status, body, response } = await callJson<EntitlementTokenResponse>(
    buildPath(ROUTES.entitlementsToken, {}, { subject: PERSON }),
    { as: "app-a" },
  );
  expect(status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");

  const jwks = (await (await call(JWKS_PATH, { protocol: null })).json()) as Jwks;
  const claims = await verifyEntitlementToken(body.token, jwks, {
    issuer: ORIGIN,
    audience: "app-a",
  });
  expect(claims.sub).toBe(PERSON);
  expect(claims.org).toBeUndefined();
  expect(claims.manifest).toBe(manifestHash);
  expect(claims.ent.toSorted()).toEqual(["app-a/analytics", "app-a/invoices", "app-a/newsletter"]);
  // Valid for a short time: 60 seconds unless configured otherwise.
  expect(claims.exp - claims.iat).toBe(60);
  expect(claims.iat).toBeGreaterThanOrEqual(before - 1);
  expect(body.expiresAt).toBe(new Date(claims.exp * 1000).toISOString());

  const withOrg = await callJson<EntitlementTokenResponse>(
    buildPath(ROUTES.entitlementsToken, {}, { subject: PERSON, org: ORG }),
    { as: "app-a" },
  );
  expect((await verifyEntitlementToken(withOrg.body.token, jwks)).org).toBe(ORG);
});

test("an app cannot ask about another app's subjects or organisations", async () => {
  await send(granted("app-a", "u1"));
  const attempts = [
    buildPath(ROUTES.entitlements, {}, { subject: PERSON }),
    buildPath(ROUTES.entitlementsToken, {}, { subject: PERSON }),
    buildPath(ROUTES.entitlements, {}, { subject: "person:app-b/u1", org: ORG }),
  ];
  for (const path of attempts) {
    const { status, body } = await callJson<Problem>(path, { as: "app-b" });
    expect(status).toBe(403);
    expect(problemCode(body)).toBe("forbidden");
  }
});

test("the query must name a subject, and an organisation where one is given", async () => {
  const bad = [
    "/v1/entitlements",
    "/v1/entitlements?subject=someone%40example.org",
    "/v1/entitlements?subject=person%3Aapp-a%2Fu1&org=person%3Aapp-a%2Fu2",
    "/v1/entitlements/token",
  ];
  for (const path of bad) {
    const { status, body } = await callJson<Problem>(path, { as: "app-a" });
    expect(status).toBe(400);
    expect(problemCode(body)).toBe("invalid_request");
    expect(JSON.stringify(body)).not.toContain("example.org");
  }
});

test("a device is decided on its own events", async () => {
  await send(
    granted("app-a", "ignored", {
      subject: "device:sub_9",
      actor: undefined,
      authority: undefined,
    } as never),
  );
  const response = await entitlements("device:sub_9");
  expect(reasons(response)).toMatchObject({ newsletter: "ok", account: "terms_not_accepted" });
});
