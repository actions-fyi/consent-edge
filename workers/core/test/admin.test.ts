import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { buildPath, ROUTES } from "@consentedge/schema";
import type { Problem, StoredEvent } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import type { Ropa } from "../src/admin/ropa.ts";
import type { SetupStatus } from "../src/admin/setup.ts";
import type { AppRecord, EventPage } from "../src/store/index.ts";
import { granted, withdrawn } from "./support/fixtures.ts";
import {
  adminToken,
  appToken,
  call,
  callAdmin,
  callJson,
  clearRecords,
  identityToken,
  inSeconds,
  oidcToken,
  OTHER_ADMIN,
  PRIVACY_CONTACT,
  registerApp,
  testStore,
} from "./support/harness.ts";
import { registerFullApp, release, setUp, submission } from "./support/policy.ts";

const APP = "app-admin";

type Refusal = Problem & Record<string, unknown>;

beforeEach(clearRecords);

/** Calls core with changed variables, as another deployment would be configured. */
async function callConfigured(
  variables: Partial<Env>,
  url: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<{ status: number; body: Refusal }> {
  const response = await createApp().fetch(
    new Request(url, { method, headers }),
    { ...env, ...variables },
    createExecutionContext(),
  );
  return { status: response.status, body: await response.json() };
}

// --- Authentication (protocol §9) -------------------------------------------------------------

test("a deployment without an admin sign-in refuses every admin request", async () => {
  const headers = { "cf-access-jwt-assertion": await adminToken() };
  for (const unset of [
    { ADMIN_JWT_ISSUER: "", ADMIN_JWT_AUDIENCE: "", ADMIN_JWKS_URL: "" },
    // Partly configured counts as not configured.
    { ADMIN_JWKS_URL: "" },
    { ADMIN_JWT_AUDIENCE: " " },
  ]) {
    for (const [path, method] of [
      ["/admin/api/setup", "GET"],
      ["/admin/api/setup", "PUT"],
      ["/admin/api/apps", "GET"],
      ["/admin/api/events", "GET"],
      ["/admin/api/anything/else", "GET"],
    ] as const) {
      const refused = await callConfigured(unset, `https://core.example${path}`, headers, method);
      expect([refused.status, refused.body["code"]], path).toEqual([403, "admin_not_configured"]);
    }
    const approve = await callConfigured(
      unset,
      `https://core.example${buildPath(ROUTES.policyVersionApprove, { id: `sha256:${"0".repeat(64)}` })}`,
      { ...headers, "consentedge-protocol": "0" },
      "POST",
    );
    expect([approve.status, approve.body["code"]]).toEqual([403, "admin_not_configured"]);
  }
});

test("with an admin hostname, the admin API exists on that hostname only", async () => {
  const headers = { "cf-access-jwt-assertion": await adminToken() };
  const variables = { ADMIN_HOSTNAME: "Admin.Example" };
  const elsewhere = await callConfigured(
    variables,
    "https://core.example/admin/api/session",
    headers,
  );
  expect(elsewhere.status).toBe(404);
  const there = await callConfigured(variables, "https://admin.example/admin/api/session", headers);
  expect(there.status).toBe(200);
  expect(there.body).toEqual({ identity: PRIVACY_CONTACT });
});

test("an admin token is verified: issuer, audience, expiry, signature", async () => {
  const none = await call("/admin/api/session", { protocol: null });
  expect(none.status).toBe(401);
  expect(((await none.json()) as Refusal)["code"]).toBe("missing_token");

  for (const [claims, code] of [
    [{ aud: "another-application" }, "wrong_audience"],
    [{ iss: "https://evil.test" }, "wrong_issuer"],
    [{ exp: inSeconds(-600) }, "expired"],
  ] as const) {
    const refused = await callAdmin<Refusal>("/session", {
      token: await adminToken("x@example.org", claims),
    });
    expect([refused.status, refused.body["code"]], code).toEqual([401, code]);
  }
  const forged = await oidcToken(
    "ci",
    {
      iss: "https://access.test",
      aud: "test-admin-audience",
      email: PRIVACY_CONTACT,
      exp: inSeconds(60),
    },
    { kid: "admin-key" },
  );
  const refused = await callAdmin<Refusal>("/session", { token: forged });
  expect([refused.status, refused.body["code"]]).toEqual([401, "bad_signature"]);

  // Tokens of other kinds are not admin tokens.
  await registerApp("app-a");
  for (const token of [
    await appToken("app-a"),
    await identityToken({ app: "app-a", user: "u1" }),
  ]) {
    expect((await callAdmin("/session", { token })).status).toBe(401);
  }

  // An OIDC ID token as a bearer token works like the Access header; the email is lowercased,
  // and without an email the subject is the identity.
  const bearer = await callJson("/admin/api/session", {
    token: await adminToken("Privacy@Example.org"),
    protocol: null,
  });
  expect(bearer.body).toEqual({ identity: PRIVACY_CONTACT });
  const noEmail = await callAdmin("/session", {
    token: await adminToken("", { email: undefined, sub: "idp|4711" }),
  });
  expect(noEmail.body).toEqual({ identity: "idp|4711" });
  expect(bearer.response.headers.get("cache-control")).toBe("no-store");

  const unknown = await callAdmin<Refusal>("/no/such/thing");
  expect(unknown.status).toBe(404);
});

// --- Setup (scope: privacy contact required) -------------------------------------------------

test("setup is incomplete until a privacy contact is named, and only they can replace themselves", async () => {
  const before = await callAdmin<SetupStatus>("/setup", { email: OTHER_ADMIN });
  expect(before.body).toMatchObject({
    complete: false,
    missing: ["privacy_contact"],
    identity: OTHER_ADMIN,
    isPrivacyContact: false,
    settings: { privacyContact: null, locales: ["en"], regions: ["EU"], variables: {} },
  });
  expect(before.body.checks.find((check) => check.id === "apps")).toMatchObject({
    ok: false,
    required: false,
  });

  // The privacy contact is required.
  for (const body of [{}, { privacyContact: "  " }, { variables: { "controller.name": "X" } }]) {
    expect((await callAdmin("/setup", { method: "PUT", body, email: OTHER_ADMIN })).status).toBe(
      400,
    );
  }
  for (const body of [
    { privacyContact: "p@example.org", variables: { "Controller Name": "X" } },
    { privacyContact: "p@example.org", variables: { "app.id": "x" } },
    { privacyContact: "p@example.org", locales: [] },
    { privacyContact: "p@example.org", regions: ["eu"] },
    { privacyContact: "p@example.org", locales: ["en", "en"] },
    { privacyContact: "p@example.org", unknown: true },
  ]) {
    expect((await callAdmin("/setup", { method: "PUT", body })).status, JSON.stringify(body)).toBe(
      400,
    );
  }
  expect((await callAdmin<SetupStatus>("/setup")).body.complete).toBe(false);

  // Any administrator names the first privacy contact.
  const named = await callAdmin<SetupStatus>("/setup", {
    method: "PUT",
    email: OTHER_ADMIN,
    body: {
      privacyContact: "Privacy@Example.org",
      locales: ["en", "de"],
      variables: { "controller.name": "Example GmbH" },
    },
  });
  expect(named.status).toBe(200);
  expect(named.body).toMatchObject({
    complete: true,
    missing: [],
    isPrivacyContact: false,
    settings: {
      privacyContact: "Privacy@Example.org",
      locales: ["en", "de"],
      regions: ["EU"],
      variables: { "controller.name": "Example GmbH" },
    },
  });
  expect((await callAdmin<SetupStatus>("/setup")).body.isPrivacyContact).toBe(true);

  // Another administrator changes neither who approves nor what the policy versions are made
  // of (locales, regions, template variables): both are the privacy contact's.
  const takeover = await callAdmin<Refusal>("/setup", {
    method: "PUT",
    email: OTHER_ADMIN,
    body: { privacyContact: OTHER_ADMIN },
  });
  expect([takeover.status, takeover.body["code"]]).toEqual([403, "not_privacy_contact"]);
  const foreign = await callAdmin<Refusal>("/setup", {
    method: "PUT",
    email: OTHER_ADMIN,
    body: { privacyContact: PRIVACY_CONTACT, regions: ["EU", "CH"] },
  });
  expect([foreign.status, foreign.body["code"]]).toEqual([403, "not_privacy_contact"]);
  const regions = await callAdmin<SetupStatus>("/setup", {
    method: "PUT",
    body: { privacyContact: PRIVACY_CONTACT, regions: ["EU", "CH"] },
  });
  expect(regions.body.settings).toMatchObject({ regions: ["EU", "CH"], locales: ["en", "de"] });

  const handover = await callAdmin<SetupStatus>("/setup", {
    method: "PUT",
    body: { privacyContact: OTHER_ADMIN },
  });
  expect(handover.body.settings.privacyContact).toBe(OTHER_ADMIN);
  expect(handover.body.isPrivacyContact).toBe(false);
});

// --- Apps and purposes -----------------------------------------------------------------------

test("apps are created, read, replaced and removed", async () => {
  const app = {
    jwksUrl: `https://${APP}.test/.well-known/jwks.json`,
    baseUrl: `https://${APP}.test`,
    ciTrust: [{ repository: "acme/app", ref: "refs/heads/main", environment: "production" }],
  };
  for (const [slug, body] of [
    ["Bad Slug", app],
    [APP, { ...app, jwksUrl: "http://insecure.example/jwks.json" }],
    [APP, { ...app, baseUrl: "ftp://files.example" }],
    [APP, { ...app, ciTrust: [{ repository: "no-slash", ref: "refs/heads/main" }] }],
    [APP, { ...app, ciTrust: [{ repository: "acme/app", ref: "main" }] }],
    [APP, { baseUrl: app.baseUrl }],
    [APP, { ...app, secret: "x" }],
  ] as const) {
    const refused = await callAdmin(`/apps/${encodeURIComponent(slug)}`, { method: "PUT", body });
    expect(refused.status, JSON.stringify(body)).toBe(400);
  }
  expect((await callAdmin<{ apps: AppRecord[] }>("/apps")).body.apps).toEqual([]);

  const created = await callAdmin<{ app: AppRecord }>(`/apps/${APP}`, { method: "PUT", body: app });
  expect(created.status).toBe(201);
  expect(created.body.app).toMatchObject({ id: APP, ...app });
  // The app can authenticate from now on.
  expect((await call("/v1/sync/root", { as: APP })).status).toBe(200);

  const replaced = await callAdmin<{ app: AppRecord }>(`/apps/${APP}`, {
    method: "PUT",
    body: { jwksUrl: app.jwksUrl },
  });
  expect(replaced.status).toBe(200);
  expect(replaced.body.app).toMatchObject({ baseUrl: null, ciTrust: [] });
  expect(replaced.body.app.createdAt).toBe(created.body.app.createdAt);

  const read = await callAdmin<{ app: AppRecord; manifest: null }>(`/apps/${APP}`);
  expect(read.body).toMatchObject({ app: { id: APP }, manifest: null });
  expect((await callAdmin<{ apps: AppRecord[] }>("/apps")).body.apps.map((a) => a.id)).toEqual([
    APP,
  ]);

  expect((await callAdmin(`/apps/${APP}`, { method: "DELETE" })).status).toBe(204);
  expect((await callAdmin(`/apps/${APP}`, { method: "DELETE" })).status).toBe(404);
  expect((await callAdmin(`/apps/${APP}`)).status).toBe(404);
  expect((await call("/v1/sync/root", { as: APP })).status).toBe(401);
});

async function publishSample(): Promise<void> {
  await registerFullApp(APP);
  await setUp({ "controller.name": "Example GmbH", "controller.address": "Berlin" });
  const body = await submission(
    APP,
    [
      { name: "newsletter", instrument: "consent", text: "News.", recipients: ["mailservice"] },
      { name: "account", instrument: "contract", text: "Account." },
    ],
    "additive",
  );
  body.manifest.purposes[0] = { ...body.manifest.purposes[0]!, retention: "P90D" };
  body.manifest.stores = [
    { id: "d1:subscribers", items: { "contact.email": [`${APP}/newsletter`] } },
  ];
  await release(APP, body);
}

test("the deployment enables and disables purposes", async () => {
  await publishSample();
  const list = () =>
    callAdmin<{ purposes: { purpose: string; enabled: boolean; optional: boolean }[] }>(
      "/purposes",
    );
  expect((await list()).body.purposes).toEqual([
    expect.objectContaining({ purpose: `${APP}/newsletter`, enabled: false, optional: true }),
    expect.objectContaining({ purpose: `${APP}/account`, enabled: true, optional: false }),
  ]);
  const enabled = await callAdmin("/purposes", {
    method: "PUT",
    body: { purpose: `${APP}/newsletter`, enabled: true },
    email: OTHER_ADMIN,
  });
  expect(enabled.status).toBe(200);
  expect((await list()).body.purposes[0]).toMatchObject({ enabled: true });
  expect(
    (
      await callAdmin("/purposes", {
        method: "PUT",
        body: { purpose: "not a purpose", enabled: true },
      })
    ).status,
  ).toBe(400);
  expect((await callAdmin<{ purposes: unknown[] }>("/purposes?app=other")).body.purposes).toEqual(
    [],
  );
});

// --- Records ---------------------------------------------------------------------------------

async function sendEvents(): Promise<void> {
  await publishSample();
  const events = [
    granted(APP, "u1", { occurredAt: "2026-11-01T10:00:00.000Z" }),
    withdrawn(APP, "u1", { occurredAt: "2026-11-02T10:00:00.000Z" }),
    granted(APP, "u2", { occurredAt: "2026-11-03T10:00:00.000Z" }),
    granted(APP, "u3", { occurredAt: "2026-11-04T10:00:00.000Z" }),
  ];
  const { status } = await callJson("/v1/events", { as: APP, body: { events } });
  expect(status).toBe(200);
}

test("events are searched by subject, purpose, type and time, page by page", async () => {
  await sendEvents();
  const search = async (query: string) => (await callAdmin<EventPage>(`/events?${query}`)).body;
  const subjects = (page: EventPage) =>
    page.entries.map((entry) => `${entry.event.subject.split("/")[1]}:${entry.event.type}`);

  expect(subjects(await search(""))).toEqual([
    "u1:granted",
    "u1:withdrawn",
    "u2:granted",
    "u3:granted",
  ]);
  expect(subjects(await search(`subject=${encodeURIComponent(`person:${APP}/u1`)}`))).toEqual([
    "u1:granted",
    "u1:withdrawn",
  ]);
  expect(subjects(await search("type=withdrawn"))).toEqual(["u1:withdrawn"]);
  expect(
    subjects(await search(`purpose=${encodeURIComponent(`${APP}/newsletter`)}&app=${APP}`)),
  ).toHaveLength(4);
  expect(subjects(await search("app=other"))).toEqual([]);
  expect(
    subjects(await search("from=2026-11-02T00:00:00.000Z&to=2026-11-04T00:00:00.000Z")),
  ).toEqual(["u1:withdrawn", "u2:granted"]);

  const first = await search("limit=3");
  expect(first.entries).toHaveLength(3);
  expect(first.next).toBe(first.entries[2]?.seq);
  const second = await search(`limit=3&cursor=${first.next}`);
  expect(subjects(second)).toEqual(["u3:granted"]);
  expect(second.next).toBeNull();
  expect(first.entries[0]).toMatchObject({ app: APP, seq: 1 });

  for (const bad of [
    "type=deleted",
    "subject=someone",
    "limit=0x10",
    "limit=501",
    "from=yesterday",
  ]) {
    expect((await callAdmin(`/events?${bad}`)).status, bad).toBe(400);
  }
});

test("a subject's records are exported as JSON", async () => {
  await sendEvents();
  const subject = `person:${APP}/u1`;
  const exported = await callAdmin<{
    subject: string;
    app: string;
    digest: string;
    events: StoredEvent[];
    grants: { purpose: string; state: string }[];
    requests: unknown[];
  }>(`/export?subject=${encodeURIComponent(subject)}`);
  expect(exported.status).toBe(200);
  expect(exported.response.headers.get("content-disposition")).toContain("attachment");
  expect(exported.body).toMatchObject({ subject, app: APP, requests: [] });
  expect(exported.body.events.map((event) => event.type)).toEqual(["granted", "withdrawn"]);
  expect(exported.body.grants).toEqual([
    expect.objectContaining({ purpose: `${APP}/newsletter`, state: "withdrawn" }),
  ]);
  expect(exported.body.digest).toBe(await (await testStore()).subjectDigest(APP, subject));

  // A device belongs to no app: the app must be named.
  expect((await callAdmin("/export?subject=device:d1")).status).toBe(400);
  const device = await callAdmin<{ events: unknown[] }>(`/export?subject=device:d1&app=${APP}`);
  expect(device.body.events).toEqual([]);
  expect((await callAdmin("/export")).status).toBe(400);
});

test("the log chain is verified on request, and tampering shows", async () => {
  await sendEvents();
  const verify = async (query = "") =>
    (
      await callAdmin<{
        verification: {
          ok: boolean;
          checked: number;
          complete?: boolean;
          seq?: number;
          fault?: string;
        };
        head: { seq: number };
        archive: { ok: boolean; segments: number };
      }>(`/log/verify${query}`)
    ).body;
  expect(await verify()).toMatchObject({
    verification: { ok: true, checked: 4, complete: true },
    head: { seq: 4 },
    archive: { ok: true, segments: 0 },
  });
  expect((await verify("?limit=2")).verification).toMatchObject({
    ok: true,
    checked: 2,
    complete: false,
  });
  expect((await verify("?after=2")).verification).toMatchObject({
    ok: true,
    checked: 2,
    complete: true,
  });

  await env.DB.prepare(
    "UPDATE events SET body = replace(body, 'granted', 'objected') WHERE seq = 3",
  ).run();
  expect((await verify()).verification).toEqual({
    ok: false,
    checked: 2,
    seq: 3,
    fault: "event_id_mismatch",
  });
});

test("the record of processing activities is generated from the published declarations", async () => {
  await publishSample();
  const { status, body } = await callAdmin<Ropa>("/ropa", { email: OTHER_ADMIN });
  expect(status).toBe(200);
  expect(body.controller).toEqual({ name: "Example GmbH", address: "Berlin" });
  expect(body.privacyContact).toBe(PRIVACY_CONTACT);
  expect(body.manifests).toEqual([expect.objectContaining({ app: APP })]);
  expect(body.activities).toEqual([
    expect.objectContaining({
      app: APP,
      purpose: `${APP}/newsletter`,
      instrument: "consent",
      class: "personal",
      owner: "person",
      optional: true,
      enabled: false,
      data: [{ item: "contact.email", operations: ["use"] }],
      recipients: ["mailservice"],
      retention: "P90D",
      stores: ["d1:subscribers"],
    }),
    expect.objectContaining({
      purpose: `${APP}/account`,
      instrument: "contract",
      enabled: true,
      recipients: [],
      retention: null,
      stores: [],
    }),
  ]);
  expect(body.activities[0]?.section).toMatch(/^sha256:/);
  expect((await callAdmin<Ropa>("/ropa?app=other")).body.activities).toEqual([]);
});

// --- Plugins ---------------------------------------------------------------------------------

test("the build's plugins are listed, configured through their schema, and evidence is exported", async () => {
  const listed = await callAdmin<{ plugins: Record<string, unknown>[] }>("/plugins");
  expect(listed.body.plugins).toEqual([
    {
      id: "sdm",
      kind: "evidence-export",
      title: "Standard-Datenschutzmodell",
      apiVersion: 0,
      config: null,
      configSchema: expect.objectContaining({ type: "object" }),
    },
  ]);
  expect(
    (await callAdmin("/plugins/sdm/config", { method: "PUT", body: { level: 3 } })).status,
  ).toBe(400);
  expect((await callAdmin("/plugins/sdm/config", { method: "PUT", body: {} })).status).toBe(200);
  expect((await callAdmin("/plugins/nope/config", { method: "PUT", body: {} })).status).toBe(404);

  await sendEvents();
  expect((await callAdmin<{ exports: unknown[] }>("/evidence")).body.exports).toEqual([
    { id: "sdm", title: "Standard-Datenschutzmodell", framework: "sdm-3.1" },
  ]);
  const { body } = await callAdmin<{
    framework: string;
    items: { id: string; evidence: { label: string; value: unknown }[] }[];
  }>("/evidence/sdm");
  expect(body.framework).toBe("sdm-3.1");
  expect(body.items.map((item) => item.id)).toEqual([
    "datenminimierung",
    "verfuegbarkeit",
    "integritaet",
    "vertraulichkeit",
    "nichtverkettung",
    "transparenz",
    "intervenierbarkeit",
  ]);
  const evidence = Object.fromEntries(
    body.items.flatMap((item) => item.evidence.map((e) => [e.label, e.value])),
  );
  expect(evidence).toMatchObject({
    "Log chain verifies": true,
    "Log entries checked": 4,
    "Admin sign-in configured": true,
    "Privacy contact named": true,
    "Published policy versions": 2,
    "Overdue requests": 0,
  });
  expect((await callAdmin("/evidence/nope")).status).toBe(404);
});
