/**
 * The admin API: sites with their settings, what waits for the privacy contact, records and
 * their proofs, requests, the log, and the record of processing.
 */
import { createExecutionContext } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { REGION_RULES } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import type { PolicyVersionDetail, ProofInspection, SetupStatus } from "../src/admin/types.ts";
import {
  approve,
  at,
  consent,
  consentOf,
  inForce,
  observe,
  privacyMd,
  proofOf,
  sendConsent,
  sendEvents,
  setUp,
  VARIABLES,
  withdrawal,
  type Json,
} from "./support/fixtures.ts";
import {
  adminToken,
  call,
  callAdmin,
  callUser,
  clearRecords,
  ORIGIN,
  OTHER_ADMIN,
  PRIVACY_CONTACT,
  registerApp,
  testStore,
  userSession,
} from "./support/harness.ts";

const APP = "app-admin";
const SITE = {
  jwksUrl: `https://${APP}.test/.well-known/jwks.json`,
  baseUrl: `https://${APP}.test`,
  gateOrigin: `https://${APP}.test`,
};

beforeEach(async () => {
  await clearRecords();
});

test("the admin API is closed without a valid admin token", async () => {
  expect((await call("/admin/api/session", { protocol: null })).status).toBe(401);
  const { appToken, gateToken } = await import("./support/harness.ts");
  await registerApp(APP);
  for (const token of [await appToken(APP), await gateToken(APP), "garbage"]) {
    expect((await call("/admin/api/apps", { token, protocol: null })).status).toBe(401);
  }
  const expired = await adminToken(PRIVACY_CONTACT, { exp: Math.floor(Date.now() / 1000) - 600 });
  expect((await callAdmin("/apps", { token: expired })).status).toBe(401);
  const wrongAudience = await adminToken(PRIVACY_CONTACT, { aud: ["another-app"] });
  expect((await callAdmin("/apps", { token: wrongAudience })).status).toBe(401);
  const session = await callAdmin("/session");
  expect(session.status).toBe(200);
  expect(session.body).toEqual({ identity: PRIVACY_CONTACT });
  expect(session.response.headers.get("cache-control")).toBe("no-store");
  // A page of another site cannot make the browser change anything.
  const crossSite = await callAdmin("/setup", {
    method: "PUT",
    body: { privacyContact: "evil@example.org" },
    headers: { "sec-fetch-site": "cross-site" },
  });
  expect(crossSite.status).toBe(403);
  expect(crossSite.body["code"]).toBe("cross_site_request");
});

test("setup names the privacy contact; only they change what approved policies will say", async () => {
  const before = await callAdmin<SetupStatus>("/setup");
  expect(before.body).toMatchObject({ complete: false, missing: ["privacy_contact"] });
  // Naming the first contact is open to any administrator.
  const named = await callAdmin<SetupStatus>("/setup", {
    method: "PUT",
    email: OTHER_ADMIN,
    body: { privacyContact: PRIVACY_CONTACT },
  });
  expect(named.status).toBe(200);
  expect(named.body).toMatchObject({ complete: true, isPrivacyContact: false });

  const settings = {
    privacyContact: PRIVACY_CONTACT,
    variables: { "contact.name": "Example Ltd", "contact.email": "privacy@example.org" },
    rightsSections: [
      { jurisdiction: ["EU"], locale: "en", markdown: "## Your rights\n\nAsk {{contact.email}}." },
    ],
  };
  const byOther = await callAdmin("/setup", { method: "PUT", email: OTHER_ADMIN, body: settings });
  expect(byOther.status).toBe(403);
  expect(byOther.body["code"]).toBe("not_privacy_contact");
  const replaced = await callAdmin("/setup", {
    method: "PUT",
    email: OTHER_ADMIN,
    body: { privacyContact: OTHER_ADMIN },
  });
  expect(replaced.status).toBe(403);
  // A subject that reads like the contact's address is not the contact.
  const bySubject = await callAdmin("/setup", {
    method: "PUT",
    token: await adminToken(PRIVACY_CONTACT, { email: undefined, sub: PRIVACY_CONTACT }),
    body: settings,
  });
  expect(bySubject.status).toBe(403);

  const saved = await callAdmin<SetupStatus>("/setup", { method: "PUT", body: settings });
  expect(saved.status).toBe(200);
  expect(saved.body.settings).toEqual(settings);
  expect(saved.body.isPrivacyContact).toBe(true);
  for (const bad of [
    { ...settings, variables: { "Not A Name": "x" } },
    { ...settings, rightsSections: [{ jurisdiction: ["UK"], locale: null, markdown: "x" }] },
    { ...settings, rightsSections: [{ jurisdiction: [], locale: null, markdown: "{{#if x}}" }] },
    { variables: {} },
  ]) {
    expect((await callAdmin("/setup", { method: "PUT", body: bad })).status).toBe(400);
  }
});

test("a site is registered with its middleware origin, validity, CSP mode, regional rules, variables and contact", async () => {
  await setUp();
  const created = await callAdmin<Json>(`/apps/${APP}`, { method: "PUT", body: SITE });
  expect(created.status).toBe(201);
  // A site starts in report-only mode, with a validity of twelve months, an ask-again lead of
  // 90 days and every regional rule.
  expect(created.body["app"]).toMatchObject({
    id: APP,
    ...SITE,
    validity: "P1Y",
    askAgainLead: "P90D",
    cspMode: "report-only",
    regionRules: null,
    variables: {},
    privacyContact: null,
  });
  const rules = await callAdmin<Json>("/region-rules");
  expect(rules.body["source"]).toMatchObject({ package: "@c15t/schema", license: "Apache-2.0" });
  expect(rules.body["rules"]).toHaveLength(REGION_RULES.length);
  // Each rule comes with its review data, to show beside the choice.
  for (const rule of rules.body["rules"] as Json[]) {
    expect(["reviewed", "pending"]).toContain(rule["review"].status);
    expect(Array.isArray(rule["review"].sources)).toBe(true);
  }
  const chosen = REGION_RULES.filter((rule) => rule.fallback || rule.default).map(
    (rule) => rule.id,
  );
  const updated = await callAdmin<Json>(`/apps/${APP}`, {
    method: "PUT",
    body: {
      ...SITE,
      validity: "P6M",
      askAgainLead: "P45D",
      cspMode: "enforce",
      regionRules: chosen,
      variables: { "contact.name": "The App Ltd" },
      privacyContact: OTHER_ADMIN,
    },
  });
  expect(updated.status).toBe(200);
  expect(updated.body["app"]).toMatchObject({
    validity: "P6M",
    askAgainLead: "P45D",
    cspMode: "enforce",
    regionRules: chosen,
    variables: { "contact.name": "The App Ltd" },
    privacyContact: OTHER_ADMIN,
  });
  const read = await callAdmin<Json>(`/apps/${APP}`);
  expect(read.body).toMatchObject({
    privacyContact: OTHER_ADMIN,
    policy: { inForce: null, pending: null, latest: null },
  });
  expect((await callAdmin<Json>("/apps")).body["apps"]).toHaveLength(1);

  const invalid = [
    { ...SITE, gateOrigin: `https://${APP}.test/path` },
    { ...SITE, gateOrigin: "http://insecure.example" },
    { ...SITE, validity: "PT1H" },
    { ...SITE, validity: "a year" },
    // The ask-again lead is shorter than the validity.
    { ...SITE, validity: "P6M", askAgainLead: "P6M" },
    { ...SITE, askAgainLead: "P2Y" },
    { ...SITE, askAgainLead: "90 days" },
    { ...SITE, cspMode: "off" },
    { ...SITE, regionRules: ["no-such-rule"] },
    { ...SITE, jwksUrl: "http://insecure.example/jwks.json" },
    { ...SITE, ciTrust: [] },
  ];
  for (const body of invalid) {
    expect(
      (await callAdmin(`/apps/${APP}`, { method: "PUT", body })).status,
      JSON.stringify(body),
    ).toBe(400);
  }
  // The app's contact and variables decide approvals: only the contact changes them.
  const taken = await callAdmin(`/apps/${APP}`, {
    method: "PUT",
    body: { ...SITE, privacyContact: PRIVACY_CONTACT },
  });
  expect(taken.status).toBe(403);
  // The app's own contact decides on its versions; the deployment's contact does not.
  await observe(APP, privacyMd(APP));
  expect((await approve(APP, 1)).status).toBe(403);
  expect((await approve(APP, 1, { variables: VARIABLES }, OTHER_ADMIN)).status).toBe(200);
  // An app with records keeps its registration.
  const kept = await callAdmin(`/apps/${APP}`, { method: "DELETE" });
  expect(kept.status).toBe(409);
  await registerApp("app-b");
  expect((await callAdmin("/apps/app-b", { method: "DELETE" })).status).toBe(204);
  expect((await callAdmin("/apps/app-b", { method: "DELETE" })).status).toBe(404);
});

test("a pending version comes with its text, the diff base, the tier, its reasons and the variables", async () => {
  await setUp({ variables: { "contact.name": "Deployment Ltd", "other.name": "unused" } });
  await registerApp(APP, undefined, { variables: { "contact.email": "app@example.org" } });
  await inForce(APP);
  const next = privacyMd(APP, {
    intro: "Write to {{contact.name}} at {{contact.email}} or {{contact.phone}}.",
    newsletterRevision: 2,
    newsletterLines: ["recipients: mailer"],
  });
  await observe(APP, next);
  await registerApp("app-b");
  await observe("app-b", privacyMd("app-b"));

  const pending = await callAdmin<{ versions: Json[] }>("/policy/pending");
  expect(
    pending.body.versions.map((entry) => [entry["version"].app, entry["version"].number]),
  ).toEqual([
    [APP, 2],
    ["app-b", 1],
  ]);
  expect(pending.body.versions[0]?.["comparison"].reasons).toMatchObject([
    { tier: "breaking", code: "revision_raised", declaration: "newsletter" },
    { tier: "breaking", code: "recipient_added", declaration: "newsletter", subject: "mailer" },
  ]);
  // A list carries no texts.
  expect(JSON.stringify(pending.body)).not.toContain("Write to");

  const detail = await callAdmin<PolicyVersionDetail>(`/apps/${APP}/policy/versions/2`);
  expect(detail.status).toBe(200);
  expect(detail.body.version).toMatchObject({ number: 2, state: "pending", tier: "breaking" });
  expect(detail.body.content).toBe(next);
  expect(detail.body.previous).toEqual({ number: 1, content: privacyMd(APP) });
  expect(detail.body.comparison).toMatchObject({
    askAgain: ["newsletter"],
    errors: [],
    text: "editorial",
  });
  expect(detail.body.current).toEqual(detail.body.comparison);
  // The settings fill in what they have: the deployment's values, overridden by the app's.
  expect(detail.body.variables).toEqual({
    required: ["contact.email", "contact.name", "contact.phone"],
    values: { "contact.email": "app@example.org", "contact.name": "Deployment Ltd" },
    missing: ["contact.phone"],
  });
  expect(detail.body.mayDecide).toBe(true);
  const forOther = await callAdmin<PolicyVersionDetail>(`/apps/${APP}/policy/versions/2`, {
    email: OTHER_ADMIN,
  });
  expect(forOther.body.mayDecide).toBe(false);

  // A preview as it would be served, with the values from the settings; a variable without a
  // value is never rendered empty.
  const preview = await callAdmin<Json>(`/apps/${APP}/policy/versions/2/preview?country=DE`);
  expect(preview.body).toMatchObject({ ok: false, missing: ["contact.phone"] });
  const first = await callAdmin<Json>(
    `/apps/${APP}/policy/versions/1/preview?country=US&region=CA`,
  );
  expect(first.body).toMatchObject({ ok: true, jurisdiction: { region: "US-CA" } });
  expect(first.body["markdown"]).toContain("Questions go to Example Ltd.");
  // consentedge's own section closes every policy it serves.
  expect(first.body["markdown"]).toContain("consentedge");
  expect(first.body["view"].parts.at(-1)).toEqual({ kind: "declaration", id: "consentedge" });

  // The versions of an app, newest first.
  const versions = await callAdmin<{ versions: Json[] }>(`/apps/${APP}/policy/versions`);
  expect(versions.body.versions.map((entry) => entry["version"].state)).toEqual([
    "pending",
    "in_force",
  ]);
  expect(versions.body.versions[1]).toMatchObject({ approvedBy: PRIVACY_CONTACT });
  expect((await callAdmin(`/apps/${APP}/policy/versions/9`)).status).toBe(404);
  expect((await callAdmin("/apps/nobody/policy/versions")).status).toBe(404);
});

test("the rights section of the visitor's jurisdiction is added when the policy is served", async () => {
  await setUp({
    variables: { ...VARIABLES, "authority.name": "the supervisory authority" },
    rightsSections: [
      {
        jurisdiction: ["US-CA"],
        locale: null,
        markdown: "## California\n\nYou may opt out of sale.",
      },
      {
        jurisdiction: ["EU"],
        locale: "en",
        markdown: "## Your rights\n\nComplain to {{authority.name}}.",
      },
    ],
  });
  await registerApp(APP);
  await observe(APP, privacyMd(APP));
  // The rights sections are not part of a version: an approval names the policy's variables
  // only, and the sections are filled from the deployment's values as they are.
  const approved = await approve(APP, 1);
  expect(approved.status).toBe(200);
  expect(approved.body.version.variables).toEqual(VARIABLES);
  const render = async (query: string) =>
    (await callAdmin<Json>(`/apps/${APP}/policy/versions/1/preview?${query}`)).body;
  const germany = await render("country=DE");
  expect(germany["markdown"]).toContain("Complain to the supervisory authority.");
  expect(germany["markdown"]).not.toContain("California");
  // The rights follow the policy's own parts and come before consentedge's own section.
  expect(germany["view"].parts.slice(-2).map((part: Json) => part["kind"])).toEqual([
    "rights",
    "declaration",
  ]);
  const california = await render("country=US&region=CA");
  expect(california["markdown"]).toContain("You may opt out of sale.");
  const texas = await render("country=US&region=TX");
  expect(texas["view"].parts.some((part: Json) => part["kind"] === "rights")).toBe(false);

  // A new value shows at once, without a new version: the section is the deployment's.
  await setUp({
    variables: { ...VARIABLES, "authority.name": "the data protection authority" },
  });
  expect((await render("country=DE"))["markdown"]).toContain(
    "Complain to the data protection authority.",
  );
  expect(await (await testStore()).latestPolicy(APP)).toMatchObject({ version: { number: 1 } });
});

test("a rights section that names a variable without a value is not saved", async () => {
  await setUp({ variables: VARIABLES });
  await registerApp(APP);
  await inForce(APP);
  const session = await userSession({ app: APP, user: "u1" });
  const choices = async () =>
    (await callUser<{ categories: unknown[]; missing: string[] }>("/choices", session)).body;
  const before = await choices();
  expect(before.categories.length).toBeGreaterThan(0);

  const refused = await callAdmin("/setup", {
    method: "PUT",
    body: {
      privacyContact: PRIVACY_CONTACT,
      rightsSections: [{ jurisdiction: [], locale: null, markdown: "Write to {{dpo.email}}." }],
    },
  });
  expect(refused.status).toBe(400);
  expect(refused.body).toMatchObject({ code: "missing_variables", missing: ["dpo.email"] });
  // Nothing was saved: the portal still shows the choices.
  expect((await choices()).categories).toEqual(before.categories);

  // With a value it is saved, and the portal and the version still render: the value is the
  // deployment's, not one of the version in force.
  const saved = await callAdmin("/setup", {
    method: "PUT",
    body: {
      privacyContact: PRIVACY_CONTACT,
      variables: { ...VARIABLES, "dpo.email": "dpo@example.org" },
      rightsSections: [{ jurisdiction: [], locale: null, markdown: "Write to {{dpo.email}}." }],
    },
  });
  expect(saved.status).toBe(200);
  const after = await choices();
  expect(after.missing).toEqual([]);
  expect(after.categories).toEqual(before.categories);
  expect((await callUser("/versions/1", session)).status).toBe(200);
  // Taking the value away again is refused as well.
  const removed = await callAdmin("/setup", {
    method: "PUT",
    body: { privacyContact: PRIVACY_CONTACT, variables: VARIABLES },
  });
  expect(removed.status).toBe(400);
});

test("a subject contact is not replaced by one that differs only in case", async () => {
  const asSub = (sub: string) => adminToken("", { sub, email: undefined });
  const first = await callAdmin("/setup", {
    method: "PUT",
    token: await asSub("UserA"),
    body: { privacyContact: "sub:UserA" },
  });
  expect(first.status).toBe(200);
  expect(first.body).toMatchObject({ isPrivacyContact: true });
  // Another administrator, whose subject differs only in case, is another identity.
  const other = await callAdmin("/setup", {
    method: "PUT",
    token: await asSub("usera"),
    body: { privacyContact: "sub:usera" },
  });
  expect(other.status).toBe(403);
  expect(other.body["code"]).toBe("not_privacy_contact");
  const still = await callAdmin<{ settings: { privacyContact: string } }>("/setup", {
    token: await asSub("UserA"),
  });
  expect(still.body.settings.privacyContact).toBe("sub:UserA");
  // An email contact is the same contact in any case.
  await callAdmin("/setup", {
    method: "PUT",
    token: await asSub("UserA"),
    body: { privacyContact: PRIVACY_CONTACT },
  });
  const cased = await callAdmin("/setup", {
    method: "PUT",
    email: OTHER_ADMIN,
    body: { privacyContact: PRIVACY_CONTACT.toUpperCase() },
  });
  expect(cased.status).toBe(200);
});

test("a stored proof is verified again and shown with its trace, button, landing point and proof of read", async () => {
  await setUp();
  await registerApp(APP);
  const version = await inForce(APP);
  const built = await consentOf(APP, version, { subject: "device:inspect" });
  expect((await sendConsent(APP, built)).status).toBe(201);

  const inspected = await callAdmin<ProofInspection>(`/apps/${APP}/consents/${built.id}`);
  expect(inspected.status).toBe(200);
  expect(inspected.body).toMatchObject({
    id: built.id,
    event: { id: built.id, type: "consent", granted: ["newsletter"] },
    verification: { ok: true },
    receipt: { verified: true, signer: "gate" },
    button: {
      id: "allow_selected",
      text: "Allow selected",
      rect: { x: 280, y: 890, width: 160, height: 40 },
    },
    landing: { x: 312, y: 905 },
    landingWithinButton: true,
    read: { endReached: true, policyEnd: 1200, maxScrollY: 600, viewportHeight: 720 },
  });
  expect(inspected.body.proof).toEqual(built.proof);
  expect(inspected.body.trace).toEqual([
    { kind: "s", t: 400, x: 0, y: 600 },
    { kind: "m", t: 650, x: 300, y: 880 },
    { kind: "m", t: 666, x: 310, y: 900 },
    { kind: "d", t: 786, x: 312, y: 905 },
    { kind: "u", t: 871, x: 312, y: 905 },
  ]);

  // A proof changed in the database no longer verifies: the record names another hash.
  const { env } = await import("cloudflare:workers");
  const tampered = { ...built.proof, button: { ...built.proof.button, text: "Refuse" } };
  await env.DB.prepare("UPDATE consent_proofs SET proof = ? WHERE event = ?")
    .bind(JSON.stringify(tampered), built.id)
    .run();
  const again = await callAdmin<ProofInspection>(`/apps/${APP}/consents/${built.id}`);
  expect(again.body.verification).toEqual({ ok: false, failures: ["hash_mismatch"] });
  expect(again.body.receipt.verified).toBe(true);

  // A keyboard consent has no landing point; a portal consent is signed by core.
  const keyboard = await consentOf(APP, version, {
    subject: "device:keys",
    proof: proofOf({ activation: "keyboard" }),
  });
  await sendConsent(APP, keyboard);
  const keys = await callAdmin<ProofInspection>(`/apps/${APP}/consents/${keyboard.id}`);
  expect(keys.body).toMatchObject({
    verification: { ok: true },
    landing: null,
    landingWithinButton: null,
    read: { endReached: false },
  });
  expect((await callAdmin(`/apps/${APP}/consents/${`sha256:${"0".repeat(64)}`}`)).status).toBe(404);
  expect((await callAdmin(`/apps/${APP}/consents/nonsense`)).status).toBe(400);
});

test("records are searched by app, party, declaration, type and time, and exported per party", async () => {
  await setUp();
  await registerApp(APP);
  await registerApp("app-b");
  const version = await inForce(APP);
  const other = await inForce("app-b");
  const person = `person:${APP}/u1`;
  const id = await consent(APP, version, { subject: person, occurredAt: at(-9000) });
  await consent(APP, version, {
    subject: "device:d1",
    offered: ["analytics"],
    granted: ["analytics"],
    occurredAt: at(-8000),
  });
  await sendEvents([withdrawal(APP, person, ["newsletter"], "gate", at(-7000))], { gate: APP });
  await consent("app-b", other, { subject: "device:d1", occurredAt: at(-6000) });

  const search = async (query: string) =>
    (await callAdmin<{ entries: Json[]; next: number | null }>(`/events?${query}`)).body;
  expect((await search("")).entries).toHaveLength(4);
  expect((await search(`app=${APP}`)).entries).toHaveLength(3);
  expect(
    (await search(`subject=${encodeURIComponent(person)}`)).entries.map(
      (entry) => entry["event"].type,
    ),
  ).toEqual(["consent", "withdrawn"]);
  // By declaration: offered in a consent, or named by a withdrawal.
  expect((await search(`app=${APP}&declaration=newsletter`)).entries).toHaveLength(2);
  expect((await search(`app=${APP}&declaration=analytics`)).entries).toHaveLength(2);
  expect((await search("declaration=ghost")).entries).toEqual([]);
  expect((await search("type=withdrawn")).entries).toHaveLength(1);
  expect((await search(`from=${encodeURIComponent(at(-7500))}`)).entries).toHaveLength(2);
  const page = await search("limit=3");
  expect(page.entries).toHaveLength(3);
  expect((await search(`limit=3&cursor=${page.next}`)).entries).toHaveLength(1);
  expect((await callAdmin("/events?purpose=x")).status).toBe(200);
  expect((await callAdmin("/events?type=granted")).status).toBe(400);

  const exported = await callAdmin<Json>(`/export?subject=${encodeURIComponent(person)}`);
  expect(exported.status).toBe(200);
  expect(exported.response.headers.get("content-disposition")).toContain("attachment");
  expect(exported.body).toMatchObject({
    subject: person,
    app: APP,
    state: { consentVersion: 2, grants: { newsletter: { state: "withdrawn" } } },
    proofs: [id],
  });
  expect(exported.body["events"]).toHaveLength(2);
  // A device names no app: the export must.
  expect((await callAdmin("/export?subject=device%3Ad1")).status).toBe(400);
  const device = await callAdmin<Json>(`/export?subject=device%3Ad1&app=${APP}`);
  expect(device.body["events"]).toHaveLength(1);
});

test("the log verifies, and the record of processing follows the declarations in force", async () => {
  await setUp({ variables: VARIABLES });
  await registerApp(APP);
  await registerApp("app-b");
  const version = await inForce(APP);
  await consent(APP, version, { subject: "device:d1" });
  await observe("app-b", privacyMd("app-b"));

  const log = await callAdmin<Json>("/log/verify");
  expect(log.body).toMatchObject({
    verification: { ok: true, checked: 1, complete: true },
    head: { seq: 1 },
  });

  const ropa = await callAdmin<Json>("/ropa");
  expect(ropa.body).toMatchObject({
    privacyContact: PRIVACY_CONTACT,
    variables: VARIABLES,
    // Only what is in force: a pending version is no processing yet.
    policies: [{ app: APP, number: 1, root: version.root }],
  });
  expect(ropa.body["activities"].map((activity: Json) => activity["declaration"])).toEqual([
    "account",
    "analytics",
    "newsletter",
  ]);
  expect(ropa.body["activities"][0]).toMatchObject({
    app: APP,
    owner: "person",
    optional: false,
    category: "necessary",
    data: { "account.email": ["collect", "store", "use"] },
    retention: "P2Y",
    cookies: ["session"],
  });
  expect(ropa.body["activities"][1]).toMatchObject({
    optional: true,
    hosts: ["*.analytics.example"],
    scripts: ["cdn.analytics.example/tag/*.js"],
    retention: null,
  });
  expect((await callAdmin<Json>("/ropa?app=app-b")).body["activities"]).toEqual([]);

  // The built-in plugins are listed with a form for their configuration.
  const plugins = await callAdmin<{ plugins: Json[] }>("/plugins");
  expect(plugins.body.plugins.map((plugin) => [plugin["id"], plugin["kind"]])).toEqual([
    ["sdm", "evidence-export"],
    ["core.notify-webhook", "notifier"],
  ]);
  const evidence = await callAdmin<Json>("/evidence/sdm");
  expect(evidence.status).toBe(200);
  expect(JSON.stringify(evidence.body)).toContain("Apps with a policy in force");
});

test("a site with a short validity and no lead named is asked again only at expiry", async () => {
  await setUp();
  // The default lead of 90 days would not be shorter than a validity of 30 days.
  const short = await callAdmin<Json>(`/apps/${APP}`, {
    method: "PUT",
    body: { ...SITE, validity: "P30D" },
  });
  expect(short.body["app"]).toMatchObject({ validity: "P30D", askAgainLead: "PT0S" });
  // The deployer may name a lead that fits.
  const named = await callAdmin<Json>(`/apps/${APP}`, {
    method: "PUT",
    body: { ...SITE, validity: "P30D", askAgainLead: "P7D" },
  });
  expect(named.body["app"]).toMatchObject({ validity: "P30D", askAgainLead: "P7D" });
  const refused = await callAdmin<Json>(`/apps/${APP}`, {
    method: "PUT",
    body: { ...SITE, validity: "P30D", askAgainLead: "P30D" },
  });
  expect([refused.status, refused.body["code"]]).toEqual([400, "invalid_periods"]);
});

test("the shortest validity is a day, unless the deployment's variable names another", async () => {
  await setUp();
  const body = { ...SITE, validity: "PT90S", askAgainLead: "PT60S" };
  const refused = await callAdmin<Json>(`/apps/${APP}`, { method: "PUT", body });
  expect([refused.status, refused.body["code"]]).toEqual([400, "invalid_periods"]);

  // A deployment that tries the two periods out lowers the limit. The lead is still checked.
  const put = async (periods: { validity: string; askAgainLead: string }) => {
    const response = await createApp().fetch(
      new Request(`${ORIGIN}/admin/api/apps/${APP}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "cf-access-jwt-assertion": await adminToken(),
        },
        body: JSON.stringify({ ...SITE, ...periods }),
      }),
      { ...bindings, MIN_VALIDITY_SECONDS: "60" },
      createExecutionContext(),
    );
    return { status: response.status, body: (await response.json()) as Json };
  };
  const taken = await put({ validity: "PT90S", askAgainLead: "PT60S" });
  expect(taken.status).toBe(201);
  expect(taken.body["app"]).toMatchObject({ validity: "PT90S", askAgainLead: "PT60S" });
  expect((await put({ validity: "PT30S", askAgainLead: "PT10S" })).status).toBe(400);
  expect((await put({ validity: "PT90S", askAgainLead: "PT90S" })).status).toBe(400);
});
