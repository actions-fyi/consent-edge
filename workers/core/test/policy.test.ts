/**
 * Policy versions (protocol §6): what core keeps, how versions are numbered and compared, who
 * decides, and when a version comes into force.
 */
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { runScheduled } from "../src/scheduled.ts";
import {
  approve,
  at,
  inForce,
  observe,
  privacyMd,
  setUp,
  VARIABLES,
  type Json,
} from "./support/fixtures.ts";
import {
  call,
  callAdmin,
  callJson,
  clearRecords,
  controlApp,
  OTHER_ADMIN,
  received,
  registerApp,
  testStore,
  waitForReceived,
} from "./support/harness.ts";

const APP = "app-policy";

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  await registerApp("app-b");
  await setUp();
});

const versions = async (app = APP) =>
  (await (await testStore()).listPolicies(app)).map((row) => [
    row.version.number,
    row.version.state,
  ]);

test("content that does not parse, or names another app, creates nothing", async () => {
  const broken = await observe(APP, "# Just a heading\n");
  expect(broken.status).toBe(200);
  expect(broken.body.status).toBe("invalid");
  expect(broken.body.issues[0]).toMatchObject({ code: "missing_header", line: 1 });

  const foreign = await observe(APP, privacyMd("app-b"));
  expect(foreign.body).toMatchObject({ status: "invalid", issues: [{ code: "app_mismatch" }] });

  const invalid = await observe(
    APP,
    privacyMd(APP).replace("category: functionality", "category: necessary"),
  );
  expect(invalid.body.status).toBe("invalid");
  expect(invalid.body.issues.map((issue) => issue.code)).toContain("optional_necessary");
  // An issue names a line and a rule, never the text of the policy.
  expect(JSON.stringify(invalid.body)).not.toContain("newsletter every");
  expect(await versions()).toEqual([]);
});

test("the same content is known; new content gets the next number; content that comes back is new", async () => {
  const a = privacyMd(APP);
  const b = privacyMd(APP, { newsletter: "A changed text." });
  expect((await observe(APP, a)).body).toMatchObject({ status: "created", version: { number: 1 } });
  const known = await observe(APP, a);
  expect(known.status).toBe(200);
  expect(known.body).toMatchObject({ status: "known", version: { number: 1 } });
  // Formatting of the comments does not change the root: still the same version.
  const reformatted = a.replace("optional: true\nowner: person", "owner: person\noptional: true");
  expect(reformatted).not.toBe(a);
  expect((await observe(APP, reformatted)).body.status).toBe("known");

  expect((await observe(APP, b)).body).toMatchObject({ status: "created", version: { number: 2 } });
  expect((await observe(APP, a)).body).toMatchObject({ status: "created", version: { number: 3 } });
  // Earlier versions that still waited are superseded by the newest; none is discarded.
  expect(await versions()).toEqual([
    [3, "pending"],
    [2, "superseded"],
    [1, "superseded"],
  ]);
  const store = await testStore();
  expect((await store.getPolicy(APP, 2))?.content).toBe(b);
});

test("only the privacy contact approves or rejects, with a value for every variable", async () => {
  await observe(APP, privacyMd(APP));
  const other = await approve(APP, 1, { variables: VARIABLES }, OTHER_ADMIN);
  expect(other.status).toBe(403);
  expect(other.body["code"]).toBe("not_privacy_contact");
  const rejectedByOther = await callAdmin(`/apps/${APP}/policy/versions/1/reject`, {
    method: "POST",
    body: {},
    email: OTHER_ADMIN,
  });
  expect(rejectedByOther.status).toBe(403);

  const missing = await approve(APP, 1, { variables: {} });
  expect(missing.status).toBe(400);
  expect(missing.body).toMatchObject({ code: "missing_variables", missing: ["contact.name"] });
  expect(await versions()).toEqual([[1, "pending"]]);

  expect((await approve(APP, 99)).status).toBe(404);
  expect((await approve("no-such-app", 1)).status).toBe(404);

  // Only the values the version needs are kept: they are what is approved.
  const ok = await approve(APP, 1, { variables: { ...VARIABLES, "unused.name": "x" } });
  expect(ok.status).toBe(200);
  expect(ok.body.version.variables).toEqual(VARIABLES);
  const row = await (await testStore()).getPolicy(APP, 1);
  expect(row?.approvedBy).toBe("privacy@example.org");

  // A decision is made once.
  const twice = await approve(APP, 1);
  expect(twice.status).toBe(409);
  expect(twice.body["type"]).toBe("urn:consentedge:problem:invalid_transition");
});

test("the protocol's own routes take the same decisions, from an administrator only", async () => {
  await observe(APP, privacyMd(APP));
  const path = `/v1/apps/${APP}/policy/versions/1/approve`;
  const body = { variables: VARIABLES };
  expect((await call(path, { as: APP, body })).status).toBe(401);
  expect((await call(path, { gate: APP, body })).status).toBe(401);
  expect((await call(path, { body })).status).toBe(401);
  const { adminToken } = await import("./support/harness.ts");
  const approved = await callJson<Json>(path, {
    body,
    headers: { "cf-access-jwt-assertion": await adminToken() },
  });
  expect(approved.status).toBe(200);
  expect(approved.body["version"].state).toBe("in_force");
});

test("a rejected version is final, and the previous one stays in force", async () => {
  await inForce(APP);
  await observe(APP, privacyMd(APP, { newsletter: "Another text." }));
  const rejected = await callAdmin<Json>(`/apps/${APP}/policy/versions/2/reject`, {
    method: "POST",
    body: {},
  });
  expect(rejected.status).toBe(200);
  expect(rejected.body["version"].state).toBe("rejected");
  expect((await approve(APP, 2)).status).toBe(409);
  expect(await versions()).toEqual([
    [2, "rejected"],
    [1, "in_force"],
  ]);
  // The app still serves the rejected content: it is the latest version, so nothing new is made.
  expect((await observe(APP, privacyMd(APP, { newsletter: "Another text." }))).body.status).toBe(
    "known",
  );
});

test("a version approved for a later date comes into force on schedule, and the app is told once", async () => {
  await inForce(APP);
  await controlApp(APP, { reset: true });
  await observe(APP, privacyMd(APP, { newsletter: "Later text." }));
  const effectiveAt = at(3_600_000);
  const approved = await approve(APP, 2, { variables: VARIABLES, effectiveAt });
  expect(approved.body.version).toMatchObject({ state: "approved", effectiveAt });
  expect((await callJson<Json>(`/v1/apps/${APP}/policy`, { gate: APP })).body.version.number).toBe(
    1,
  );

  expect((await runScheduled(env, Date.now())).inForce).toEqual([]);
  const later = Date.now() + 3_700_000;
  expect((await runScheduled(env, later)).inForce).toEqual([{ app: APP, number: 2 }]);
  expect((await runScheduled(env, later + 1000)).inForce).toEqual([]);
  expect(await versions()).toEqual([
    [2, "in_force"],
    [1, "superseded"],
  ]);
  await waitForReceived(
    APP,
    (request) => request.body?.["type"] === "policy.in_force" && request.body["number"] === 2,
  );
  const announcements = (await received(APP)).filter(
    (request) => request.body?.["type"] === "policy.in_force" && request.body["number"] === 2,
  );
  expect(announcements).toHaveLength(1);
  expect(announcements[0]?.body?.["effectiveAt"]).toBe(effectiveAt);
});

test("a change that breaks the revision rules is not approved", async () => {
  await inForce(APP);
  // A recipient added to an optional declaration is breaking; the revision was not raised.
  const observed = await observe(APP, privacyMd(APP, { newsletterLines: ["recipients: mailer"] }));
  expect(observed.body.version).toMatchObject({ number: 2, tier: "breaking" });
  const detail = await callAdmin<Json>(`/apps/${APP}/policy/versions/2`);
  expect(detail.body["comparison"].errors).toMatchObject([
    { code: "breaking_without_revision", declaration: "newsletter" },
  ]);
  const refused = await approve(APP, 2);
  expect(refused.status).toBe(422);
  expect(refused.body["type"]).toBe("urn:consentedge:problem:invalid_policy");
  expect(refused.body["errors"]).toMatchObject([{ code: "breaking_without_revision" }]);
  expect(await versions()).toEqual([
    [2, "pending"],
    [1, "in_force"],
  ]);
});

test("a revision raised without a change of the declaration is approved, with a note", async () => {
  await inForce(APP);
  // The repository raised the revision because a data path changed. Core cannot see that.
  const observed = await observe(APP, privacyMd(APP, { newsletterRevision: 2 }));
  expect(observed.body.version).toMatchObject({ number: 2, tier: "breaking" });
  const detail = await callAdmin<Json>(`/apps/${APP}/policy/versions/2`);
  expect(detail.body["comparison"]).toMatchObject({
    errors: [],
    reasons: [{ tier: "breaking", code: "revision_raised", declaration: "newsletter" }],
    notes: [{ code: "revision_raised_without_breaking_change", declaration: "newsletter" }],
    askAgain: ["newsletter"],
  });
  expect((await approve(APP, 2, { variables: VARIABLES })).status).toBe(200);
  expect(await versions()).toEqual([
    [2, "in_force"],
    [1, "superseded"],
  ]);
});

test("a declaration that comes back must start above the revisions it had in force", async () => {
  await inForce(APP, privacyMd(APP, { newsletterRevision: 3 }));
  await observe(APP, privacyMd(APP, { newsletterRevision: 3, withoutAnalytics: true }));
  expect((await approve(APP, 2)).status).toBe(200);
  // Analytics had revision 1 in force. It comes back with revision 1: refused.
  await observe(APP, privacyMd(APP, { newsletterRevision: 3 }));
  const refused = await approve(APP, 3);
  expect(refused.status).toBe(422);
  expect(refused.body["errors"]).toMatchObject([
    { code: "revision_not_above_history", declaration: "analytics" },
  ]);
});

test("an administrator authors the policy of a site without the SDK", async () => {
  const content = privacyMd(APP, { intro: "Written in the dashboard." });
  const authored = await callAdmin<Json>(`/apps/${APP}/policy/authored`, {
    method: "POST",
    body: { content },
    email: OTHER_ADMIN,
  });
  expect(authored.status).toBe(201);
  expect(authored.body).toMatchObject({
    status: "created",
    version: { number: 1, source: "authored", state: "pending" },
  });
  const invalid = await callAdmin<Json>(`/apps/${APP}/policy/authored`, {
    method: "POST",
    body: { content: "nothing" },
  });
  expect(invalid.body["status"]).toBe("invalid");
  // The app's server cannot author a policy.
  expect(
    (await call(`/v1/apps/${APP}/policy/authored`, { as: APP, body: { content } })).status,
  ).toBe(401);
  // No variables: approval needs none.
  expect((await approve(APP, 1, { variables: {} })).body.version.state).toBe("in_force");
});

test("the privacy contact is told of a new pending version through the queue, never in the request", async () => {
  await controlApp("app-hooks", { reset: true });
  const configured = await callAdmin("/plugins/core.notify-webhook/config", {
    method: "PUT",
    body: { url: "https://app-hooks.test/__notify" },
  });
  expect(configured.status).toBe(200);
  const observed = await observe(APP, privacyMd(APP));
  expect(observed.status).toBe(201);
  const notified = await waitForReceived(
    "app-hooks",
    // Notifications of earlier tests may still be in the queue: take this version's.
    (request) => request.path === "/__notify" && request.body?.["type"] === "policy.pending",
  );
  expect(notified.body).toEqual({
    type: "policy.pending",
    app: APP,
    number: 1,
    root: observed.body.version.root,
    tier: "additive",
  });
});

test("an app's policy is its own: another app's middleware and server see nothing of it", async () => {
  await inForce(APP);
  for (const path of [
    `/v1/apps/${APP}/policy`,
    `/v1/apps/${APP}/policy/versions`,
    `/v1/apps/${APP}/policy/versions/1`,
  ]) {
    for (const caller of [{ gate: "app-b" }, { as: "app-b" }] as const) {
      const response = await callJson(path, caller);
      expect(response.status, path).toBe(403);
      expect(response.body["code"]).toBe("foreign_app");
    }
  }
  const reported = await callJson(`/v1/apps/${APP}/policy/observed`, {
    gate: "app-b",
    body: { content: privacyMd(APP), observedAt: at() },
  });
  expect(reported.status).toBe(403);
  expect(await versions()).toEqual([[1, "in_force"]]);
  expect(await versions("app-b")).toEqual([]);
  // The app's own server reads, but does not report: that is the middleware's.
  const byServer = await callJson(`/v1/apps/${APP}/policy/observed`, {
    as: APP,
    body: { content: privacyMd(APP), observedAt: at() },
  });
  expect(byServer.status).toBe(403);
  expect(byServer.body["code"]).toBe("wrong_caller");
});
