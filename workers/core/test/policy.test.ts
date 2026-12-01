/**
 * Policy versions (protocol §6): what core keeps, how versions are numbered and compared, who
 * decides, and when a version comes into force.
 */
import { env } from "cloudflare:workers";
import type { PolicyVersion } from "@consentedge/schema";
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
    (request) =>
      request.path === "/__notify" &&
      request.body?.["type"] === "policy.pending" &&
      request.body["root"] === observed.body.version.root,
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

test("a changed variable value becomes a new pending version of the same text", async () => {
  const first = await inForce(APP);
  expect(first.variables).toEqual(VARIABLES);
  const preview = async (number: number) =>
    (await callAdmin<Json>(`/apps/${APP}/policy/versions/${number}/preview?country=DE`)).body;
  expect((await preview(1))["markdown"]).toContain("Example Ltd");

  // The privacy contact changes the contact's name in the deployment settings.
  await setUp({ variables: { "contact.name": "Example GmbH" } });
  // The version in force is untouched: what was approved is what is served.
  expect(await versions()).toEqual([
    [2, "pending"],
    [1, "in_force"],
  ]);
  expect((await preview(1))["markdown"]).toContain("Example Ltd");
  const store = await testStore();
  const pending = await store.getPolicy(APP, 2);
  expect(pending?.version).toMatchObject({ root: first.root, source: "served", variables: null });
  expect(pending?.content).toBe(privacyMd(APP));
  // The app serves the same text as before: nothing new for core, and no further version.
  expect((await observe(APP, privacyMd(APP))).body).toMatchObject({
    status: "known",
    version: { number: 2 },
  });

  // Approved with the new value, it is in force. The app did not change a line.
  const approved = await approve(APP, 2, { variables: { "contact.name": "Example GmbH" } });
  expect(approved.body.version).toMatchObject({ state: "in_force", number: 2 });
  expect((await preview(2))["markdown"]).toContain("Example GmbH");
  const served = await callJson<{ version: PolicyVersion }>(`/v1/apps/${APP}/policy`, {
    gate: APP,
  });
  expect(served.body.version.variables).toEqual({ "contact.name": "Example GmbH" });

  // Saving the same values again, or a value no version uses, makes no version.
  await setUp({ variables: { "contact.name": "Example GmbH", unused: "x" } });
  expect((await versions()).map(([number]) => number)).toEqual([2, 1]);
});

test("a value an app overrides is the one that counts for that app", async () => {
  await inForce(APP);
  await inForce("app-b");
  const put = (variables: Record<string, string>) =>
    callAdmin(`/apps/${APP}`, {
      method: "PUT",
      body: {
        jwksUrl: `https://${APP}.test/.well-known/jwks.json`,
        baseUrl: `https://${APP}.test`,
        variables,
      },
    });
  expect((await put({ "contact.name": "Shop Ltd" })).status).toBe(200);
  expect(await versions(APP)).toEqual([
    [2, "pending"],
    [1, "in_force"],
  ]);
  expect(await versions("app-b")).toEqual([[1, "in_force"]]);
  // While that version waits, a further change makes no second one: it is approved with the
  // values of then.
  expect((await put({ "contact.name": "Shop GmbH" })).status).toBe(200);
  expect((await versions(APP)).map(([number]) => number)).toEqual([2, 1]);
  // A deployment value the app overrides does not reach it.
  await setUp({ variables: { "contact.name": "Group Ltd" } });
  expect((await versions(APP)).map(([number]) => number)).toEqual([2, 1]);
  expect(await versions("app-b")).toEqual([
    [2, "pending"],
    [1, "in_force"],
  ]);
});

test("an approved version that waits for its date can be taken back; one in force cannot", async () => {
  await inForce(APP);
  const second = await observe(APP, privacyMd(APP, { withoutAnalytics: true }));
  expect(second.body.version.number).toBe(2);
  const approved = await approve(APP, 2, { variables: VARIABLES, effectiveAt: at(86_400_000) });
  expect(approved.body.version.state).toBe("approved");
  const reject = (number: number, email?: string) =>
    callAdmin(`/apps/${APP}/policy/versions/${number}/reject`, {
      method: "POST",
      body: {},
      ...(email === undefined ? {} : { email }),
    });
  // Only the privacy contact takes an approval back.
  expect((await reject(2, OTHER_ADMIN)).status).toBe(403);
  const taken = await reject(2);
  expect(taken.status).toBe(200);
  expect(await versions()).toEqual([
    [2, "rejected"],
    [1, "in_force"],
  ]);
  // It never comes into force, also when its date has come.
  await runScheduled(env, Date.now() + 2 * 86_400_000);
  expect((await versions())[0]).toEqual([2, "rejected"]);
  // A version in force is replaced, not rejected.
  const inForceNow = await reject(1);
  expect(inForceNow.status).toBe(409);
  expect(inForceNow.body["type"]).toBe("urn:consentedge:problem:invalid_transition");
});

test("the policy of a site has one source: served or authored", async () => {
  await inForce(APP);
  const author = (app: string, content: string) =>
    callAdmin(`/apps/${app}/policy/authored`, { method: "POST", body: { content } });
  // The app serves its policy: an administrator cannot write over it.
  const over = await author(APP, privacyMd(APP, { withoutAnalytics: true }));
  expect(over.status).toBe(409);
  expect(over.body).toMatchObject({ code: "policy_source_mismatch", source: "served" });
  expect(await versions()).toEqual([[1, "in_force"]]);
  // A site whose policy is authored: what a middleware reads there does not replace it.
  expect((await author("app-b", privacyMd("app-b"))).status).toBe(201);
  const observed = await observe("app-b", privacyMd("app-b", { withoutAnalytics: true }));
  expect(observed.status).toBe(409);
  expect(observed.body).toMatchObject({ code: "policy_source_mismatch", source: "authored" });
  expect(await versions("app-b")).toEqual([[1, "pending"]]);
});

test("zones and deletion rules are part of a version, and their changes have a tier", async () => {
  const deletion =
    'deletion: host *.analytics.example = user "Delete your profile there." https://privacy.analytics.example/delete';
  const first = await inForce(
    APP,
    privacyMd(APP, { accountLines: ["zones: /portal/*"], analyticsLines: ["zones: /shop/*"] }),
  );
  const snapshot = (version: PolicyVersion, id: string) =>
    version.declarations.find((entry) => entry.id === id);
  expect(snapshot(first, "account")).toMatchObject({ zones: ["/portal/*"], deletion: [] });
  expect(snapshot(first, "analytics")).toMatchObject({ zones: ["/shop/*"] });

  // Wider zones of an optional declaration are breaking; of a required one additive. A deletion
  // rule added is additive.
  const widened = await observe(
    APP,
    privacyMd(APP, {
      accountLines: ["zones: /portal/*, /account/*"],
      analyticsLines: ["zones: /shop/*, /portal/*", deletion],
    }),
  );
  expect(widened.body.version).toMatchObject({ number: 2, tier: "breaking" });
  const detail = await callAdmin<Json>(`/apps/${APP}/policy/versions/2`);
  const codes = (detail.body["comparison"].reasons as Json[])
    .map((reason) => [reason["declaration"], reason["code"], reason["tier"]].join(" "))
    .toSorted();
  expect(codes).toEqual([
    "account zone_widened additive",
    "analytics deletion_changed additive",
    "analytics zone_widened breaking",
  ]);
  // The reviewer reads the zones and the deletion rules of the version itself.
  const reviewed = detail.body["version"] as PolicyVersion;
  expect(snapshot(reviewed, "analytics")).toMatchObject({
    zones: ["/portal/*", "/shop/*"],
    deletion: [
      {
        kind: "host",
        pattern: "*.analytics.example",
        how: "user",
        text: "Delete your profile there.",
        link: "https://privacy.analytics.example/delete",
      },
    ],
  });

  // A zone a dependency does not cover, and a deletion rule for a host that is not declared,
  // make the content invalid: no version is created.
  for (const [lines, code] of [
    [["depends-on: newsletter", "zones: /shop/*"], null],
    [['deletion: host other.example = manual "Ask them."'], "deletion_host_not_declared"],
  ] as const) {
    const response = await observe(APP, privacyMd(APP, { analyticsLines: [...lines] }));
    if (code === null) expect(response.body.status).toBe("created");
    else {
      expect(response.body.status).toBe("invalid");
      expect(response.body.issues.map((issue) => issue.code)).toContain(code);
    }
  }
  const narrower = await observe(
    APP,
    privacyMd(APP, {
      newsletterLines: ["zones: /shop/*"],
      analyticsLines: ["depends-on: newsletter"],
    }),
  );
  expect(narrower.body.status).toBe("invalid");
  expect(narrower.body.issues.map((issue) => issue.code)).toContain("dependency_zone");
});
