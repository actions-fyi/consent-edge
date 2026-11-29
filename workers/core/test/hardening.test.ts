/**
 * What an authenticated party must not be able to do: cross-site requests to the admin API,
 * becoming the privacy contact by a look-alike identity, consenting for somebody else, reading
 * without the authority to, and filling the log.
 */
import { buildPath, ROUTES } from "@consentedge/schema";
import type { EntitlementsResponse, EventResult, Hash, Problem } from "@consentedge/schema";
import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { USER_WRITES_PER_HOUR } from "../src/routes/user.ts";
import { CHECKPOINT_KEY } from "../src/log/checkpoint.ts";
import { granted } from "./support/fixtures.ts";
import {
  adminToken,
  call,
  callAdmin,
  callJson,
  callUser,
  clearRecords,
  controlApp,
  identityToken,
  ORIGIN,
  OTHER_ADMIN,
  PRIVACY_CONTACT,
  registerApp,
  testStore,
  userSession,
  waitForReceived,
} from "./support/harness.ts";
import { registerFullApp, release, schedule, setUp, submission, submit } from "./support/policy.ts";

const APP = "app-requests";
const NEWSLETTER = { name: "newsletter", instrument: "consent", text: "We send news." } as const;
const ANALYTICS = {
  name: "analytics",
  instrument: "legitimate_interest",
  text: "We count visits.",
} as const;
const ACCOUNT = { name: "account", instrument: "contract", text: "We run your account." } as const;

type Refusal = Problem & Record<string, unknown>;

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerFullApp(APP);
  await setUp({ "controller.name": "Example GmbH" });
});

async function published() {
  const released = await release(
    APP,
    await submission(APP, [NEWSLETTER, ANALYTICS, ACCOUNT], "additive"),
  );
  await callAdmin("/purposes", {
    method: "PUT",
    body: { purpose: `${APP}/newsletter`, enabled: true },
  });
  return released;
}

function version(released: Awaited<ReturnType<typeof published>>, document: string): Hash {
  const found = released.policyVersions.find((record) => record.version.document === document);
  if (!found) throw new Error(`No ${document}`);
  return found.id;
}

// --- Admin API ------------------------------------------------------------------------------

test("the admin API refuses state-changing requests that another site made the browser send", async () => {
  const { body } = await submit(APP, await submission(APP, [NEWSLETTER], "additive"));
  const id = body.policyVersions[0]?.id as Hash;
  const approve = `/policy-versions/${encodeURIComponent(id)}/approve`;
  const send = async (
    path: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ) => {
    const response = await call(`/admin/api${path}`, {
      method: init.method,
      protocol: null,
      headers: { ...init.headers, "cf-access-jwt-assertion": await adminToken() },
      ...(init.body === undefined ? {} : { rawBody: init.body }),
    });
    return { status: response.status, body: (await response.json()) as Refusal };
  };

  // An auto-submitting form on another site: a foreign origin, a form content type.
  for (const headers of [
    { origin: "https://evil.example" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site", origin: ORIGIN },
  ]) {
    const refused = await send(approve, { method: "POST", headers });
    expect([refused.status, refused.body["code"]]).toEqual([403, "cross_site_request"]);
  }
  expect((await (await testStore()).getPolicyVersion(id))?.state).toBe("pending");

  // A body that is not JSON is not read, wherever it comes from.
  const plain = await exports.default.fetch(
    new Request(`${ORIGIN}/admin/api/purposes`, {
      method: "PUT",
      headers: { "cf-access-jwt-assertion": await adminToken(), "content-type": "text/plain" },
      body: JSON.stringify({ purpose: `${APP}/newsletter`, enabled: false }),
    }),
  );
  expect(plain.status).toBe(415);

  // The dashboard itself: same origin, and reading is never affected.
  const own = await send(approve, {
    method: "POST",
    headers: { origin: ORIGIN, "sec-fetch-site": "same-origin" },
  });
  expect(own.status).toBe(200);
  const read = await send("/session", {
    method: "GET",
    headers: { origin: "https://evil.example" },
  });
  expect(read.status).toBe(200);

  // The protocol's approval endpoint is guarded the same way.
  const other = await submit(
    APP,
    await submission(APP, [{ ...NEWSLETTER, text: "News." }], "additive", { commit: "5a5a5a5" }),
  );
  const viaProtocol = await call(
    buildPath(ROUTES.policyVersionApprove, { id: other.body.policyVersions[0]?.id ?? "" }),
    { method: "POST", token: await adminToken(), headers: { origin: "https://evil.example" } },
  );
  expect(viaProtocol.status).toBe(403);
});

test("nobody becomes the privacy contact by a subject or an unverified email that reads like the contact's", async () => {
  const { body } = await submit(APP, await submission(APP, [NEWSLETTER], "additive"));
  const approve = `/policy-versions/${encodeURIComponent(body.policyVersions[0]?.id ?? "")}/approve`;

  const subject = await adminToken("x", { email: undefined, sub: PRIVACY_CONTACT });
  expect((await callAdmin<Refusal>(approve, { method: "POST", token: subject })).body["code"]).toBe(
    "not_privacy_contact",
  );
  const unverified = await adminToken(PRIVACY_CONTACT, { email_verified: false, sub: "attacker" });
  const refused = await callAdmin<Refusal>(approve, { method: "POST", token: unverified });
  expect([refused.status, refused.body["code"]]).toEqual([403, "not_privacy_contact"]);
  expect((await callAdmin("/session", { token: unverified })).body).toEqual({
    identity: "attacker",
  });

  // A contact named by subject is matched by subject, exactly.
  await callAdmin("/setup", { method: "PUT", body: { privacyContact: "sub:idp|4711" } });
  const byEmail = await adminToken("idp|4711@example.org", { sub: "someone" });
  expect((await callAdmin(approve, { method: "POST", token: byEmail })).status).toBe(403);
  const bySubject = await adminToken("x", { email: undefined, sub: "idp|4711" });
  expect((await callAdmin(approve, { method: "POST", token: bySubject })).status).toBe(200);
});

test("an app with records keeps its registration", async () => {
  await published();
  const refused = await callAdmin<Refusal>(`/apps/${APP}`, { method: "DELETE" });
  expect([refused.status, refused.body["code"]]).toEqual([409, "app_has_records"]);
  expect((await callAdmin(`/apps/${APP}`)).status).toBe(200);
});

// --- Event intake ---------------------------------------------------------------------------

async function intake(events: unknown[]): Promise<EventResult[]> {
  const { body } = await callJson<{ results: EventResult[] }>(ROUTES.events.path, {
    as: APP,
    body: { events },
  });
  return body.results;
}

async function entitled(subject: string, purpose: string): Promise<boolean | undefined> {
  const { body } = await callJson<EntitlementsResponse>(
    buildPath(ROUTES.entitlements, {}, { subject }),
    { as: APP },
  );
  return body.decisions.find((decision) => decision.purpose === `${APP}/${purpose}`)?.entitled;
}

test("intake refuses a consent somebody else gave for a person", async () => {
  await published();
  const member = `person:${APP}/member`;
  const byAdmin = { ...granted(APP, "member"), actor: `person:${APP}/orgadmin` };
  expect(await intake([byAdmin])).toEqual([
    expect.objectContaining({ status: "rejected", reason: "not_the_data_subject" }),
  ]);
  expect(await entitled(member, "newsletter")).toBe(false);
  // The member's own consent counts; anybody with the authority may end it.
  expect((await intake([granted(APP, "member")]))[0]?.status).toBe("stored");
  expect(await entitled(member, "newsletter")).toBe(true);
  const ended = {
    ...granted(APP, "member"),
    type: "withdrawn",
    actor: `person:${APP}/orgadmin`,
    occurredAt: new Date().toISOString(),
  };
  expect((await intake([ended]))[0]?.status).toBe("stored");
  expect(await entitled(member, "newsletter")).toBe(false);
});

test("intake refuses events that do not fit the purpose's instrument, and acceptance of the notice", async () => {
  const released = await published();
  const person = `person:${APP}/u1`;
  const base = { v: 0, subject: person, actor: person, origin: "app" } as const;
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const objected = {
    ...base,
    type: "objected",
    authority: ["privacy.manage"],
    purpose: `${APP}/analytics`,
    revision: 1,
    occurredAt: at(-5000),
  };
  expect((await intake([objected]))[0]?.status).toBe("stored");
  expect(await entitled(person, "analytics")).toBe(false);

  // A later `withdrawn` or `granted` would be the last event and undo the objection.
  const undo = (type: string) => ({
    ...base,
    type,
    authority: ["consent.manage"],
    purpose: `${APP}/analytics`,
    revision: 1,
    occurredAt: at(-1000),
  });
  expect(await intake([undo("withdrawn"), undo("granted")])).toEqual([
    expect.objectContaining({ status: "rejected", reason: "wrong_instrument" }),
    expect.objectContaining({ status: "rejected", reason: "wrong_instrument" }),
  ]);
  expect(await entitled(person, "analytics")).toBe(false);

  const accepted = (document: string) => ({
    ...base,
    type: "accepted",
    authority: ["terms.accept"],
    document,
    policy: version(released, document),
    revision: 1,
    occurredAt: at(-1000),
  });
  expect(await intake([accepted("privacy_notice"), accepted("terms")])).toEqual([
    expect.objectContaining({ status: "rejected", reason: "not_acceptable" }),
    expect.objectContaining({ status: "stored" }),
  ]);

  // A request recorded by the app cannot carry a deadline later than a month.
  const request = (deadline: string) => ({
    ...base,
    type: "request_erasure",
    authority: ["data.request"],
    request: "r1",
    deadline,
    occurredAt: at(-1000),
  });
  expect(await intake([request("2031-01-01T00:00:00.000Z"), request(at(30 * 86_400_000))])).toEqual(
    [
      expect.objectContaining({ status: "rejected", reason: "deadline_too_late" }),
      expect.objectContaining({ status: "stored" }),
    ],
  );
});

// --- User API -------------------------------------------------------------------------------

test("an identity token must be minted for this deployment", async () => {
  const open = async (claims: Record<string, unknown>) =>
    call("/user/api/session", {
      method: "POST",
      protocol: null,
      token: await identityToken({ app: APP, user: "u1" }, claims),
    });
  expect((await open({ aud: undefined })).status).toBe(401);
  expect((await open({ aud: "https://staging.example" })).status).toBe(401);
  expect((await open({})).status).toBe(201);
});

test("reading requests and records follows the rules for filing and acting", async () => {
  await published();
  const owner = await userSession({ app: APP, user: "u1" });
  const filed = await callUser<{ request: { id: string } }>("/requests", owner, {
    body: { kind: "export" },
  });
  expect(filed.status).toBe(201);
  const id = filed.body.request.id;

  // Another person acting for u1, and u1 without the authority to file requests.
  const other = await userSession({
    app: APP,
    user: "u2",
    subject: `person:${APP}/u1`,
    authority: ["terms.accept", "data.request"],
  });
  const unauthorised = await userSession({ app: APP, user: "u1", authority: ["terms.accept"] });
  for (const path of ["/requests", `/requests/${id}`]) {
    expect((await callUser<Refusal>(path, other)).body["code"]).toBe("not_the_data_subject");
    expect((await callUser<Refusal>(path, unauthorised)).body["code"]).toBe("missing_authority");
  }
  expect((await callUser("/records", other)).status).toBe(403);
  expect((await callUser("/records", unauthorised)).status).toBe(200);
  expect((await callUser(`/requests/${id}`, owner)).status).toBe(200);
});

test("an erasure names a purpose the app has in force, and a download link is an https URL", async () => {
  await published();
  const session = await userSession({ app: APP, user: "u1" });
  for (const purpose of ["app-b/anything", `${APP}/never-declared`]) {
    const refused = await callUser("/requests", session, { body: { kind: "erasure", purpose } });
    expect(refused.status).toBe(404);
  }
  const one = await callUser("/requests", session, {
    body: { kind: "erasure", purpose: `${APP}/newsletter` },
  });
  expect(one.status).toBe(201);

  const filed = await callUser<{ request: { id: string } }>("/requests", session, {
    body: { kind: "export" },
  });
  const id = filed.body.request.id;
  await waitForReceived(APP, (r) => r.path === "/export");
  await controlApp(APP, {
    statuses: {
      [`job-${id}`]: {
        id: `job-${id}`,
        kind: "export",
        status: "completed",
        download: {
          url: "javascript:alert(document.domain)",
          expiresAt: "2027-01-01T00:00:00.000Z",
        },
      },
    },
  });
  type View = { request: { status: string; download?: unknown } };
  let view = await callUser<View>(`/requests/${id}`, session);
  for (let i = 0; i < 80 && view.body.request.status !== "completed"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    view = await callUser<View>(`/requests/${id}`, session);
  }
  // The completion counts; the link is not passed on.
  expect(view.body.request.status).toBe("completed");
  expect(view.body.request.download).toBeUndefined();
});

test("one signed-in user cannot fill the log", async () => {
  const released = await published();
  const session = await userSession({ app: APP, user: "u1" });
  const store = await testStore();
  const count = async () => (await store.subjectEvents(APP, `person:${APP}/u1`)).length;

  // Seeing or accepting the same version again adds no record.
  const notice = version(released, "privacy_notice");
  const first = await callUser<{ event: string }>("/notices", session, {
    body: { policy: notice },
  });
  expect(first.status).toBe(201);
  for (let i = 0; i < 5; i++) {
    const again = await callUser<{ event: string }>("/notices", session, {
      body: { policy: notice },
    });
    expect([again.status, again.body.event]).toEqual([200, first.body.event]);
  }
  const terms = version(released, "terms");
  expect((await callUser("/acceptances", session, { body: { policy: terms } })).status).toBe(201);
  expect((await callUser("/acceptances", session, { body: { policy: terms } })).status).toBe(200);
  expect(await count()).toBe(2);
  // The privacy notice is not accepted at all.
  const refused = await callUser<Refusal>("/acceptances", session, { body: { policy: notice } });
  expect([refused.status, refused.body["code"]]).toEqual([403, "not_acceptable"]);

  // What does add a record is counted per subject and hour.
  let stored = 2;
  let limited: { status: number; response: Response } | undefined;
  for (let i = 0; i < USER_WRITES_PER_HOUR + 5 && !limited; i++) {
    const response = await callUser("/choices", session, {
      body: { purpose: `${APP}/newsletter`, granted: false },
    });
    if (response.status === 201) stored += 1;
    else limited = response;
  }
  expect(limited?.status).toBe(429);
  expect(Number(limited?.response.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(stored).toBe(USER_WRITES_PER_HOUR);
  expect(await count()).toBe(USER_WRITES_PER_HOUR);
  // Another subject is not affected, and a new session of the same subject does not help.
  const fresh = await userSession({ app: APP, user: "u1" });
  expect(
    (await callUser("/choices", fresh, { body: { purpose: `${APP}/newsletter`, granted: false } }))
      .status,
  ).toBe(429);
  const neighbour = await userSession({ app: APP, user: "u2" });
  expect(
    (
      await callUser("/choices", neighbour, {
        body: { purpose: `${APP}/newsletter`, granted: false },
      })
    ).status,
  ).toBe(201);
  // The scheduled run forgets budgets whose hour has passed.
  expect(await store.forgetExpiredBudgets(new Date(Date.now() + 2 * 3_600_000).toISOString())).toBe(
    2,
  );
});

// --- The log --------------------------------------------------------------------------------

test("verification notices an indexed column that no longer says what the event says", async () => {
  await published();
  await intake([granted(APP, "u1")]);
  const withdrawn = {
    ...granted(APP, "u1"),
    type: "withdrawn",
    occurredAt: new Date().toISOString(),
  };
  await intake([withdrawn]);
  const store = await testStore();
  expect(await store.verifyLog()).toMatchObject({ ok: true, complete: true });
  // The withdrawal is made to look like something the grant does not depend on.
  await env.DB.prepare("UPDATE events SET type = 'notice_shown' WHERE type = 'withdrawn'").run();
  expect(await store.verifyLog()).toMatchObject({ ok: false, fault: "column_mismatch" });
});

test("a log cut back or written anew no longer matches the signed checkpoint", async () => {
  await published();
  const status = async () =>
    (
      await callAdmin<{
        verification: { ok: boolean };
        checkpoint: { status: string; ok: boolean; checkpoint?: { seq: number } };
      }>("/log/verify")
    ).body;
  await env.ARCHIVE.delete(CHECKPOINT_KEY);
  expect((await status()).checkpoint).toEqual({ status: "none", ok: true });

  await intake([granted(APP, "u1"), granted(APP, "u2"), granted(APP, "u3")]);
  await schedule();
  const head = (await (await testStore()).logHead()).seq;
  expect((await status()).checkpoint).toMatchObject({
    status: "ok",
    ok: true,
    checkpoint: { seq: head },
  });

  // Whoever can write the table removes the last entries: the chain that is left is intact.
  await env.DB.prepare("DELETE FROM events WHERE seq > ?")
    .bind(head - 2)
    .run();
  const cut = await status();
  expect(cut.verification.ok).toBe(true);
  expect(cut.checkpoint).toMatchObject({ status: "truncated", ok: false });
  // The scheduled run does not sign the shortened log over the evidence.
  await schedule();
  expect((await status()).checkpoint).toMatchObject({
    status: "truncated",
    checkpoint: { seq: head },
  });

  // New entries at the old positions are another log.
  await intake([granted(APP, "u4"), granted(APP, "u5")]);
  expect((await status()).checkpoint).toMatchObject({ status: "rewritten", ok: false });

  // A checkpoint somebody put there without core's key is not believed.
  await env.ARCHIVE.put(CHECKPOINT_KEY, "eyJhbGciOiJub25lIn0.eyJzZXEiOjB9.");
  expect((await status()).checkpoint).toEqual({ status: "invalid", ok: false });
  await env.ARCHIVE.delete(CHECKPOINT_KEY);
});

// --- Who decides on policy versions ------------------------------------------------------------

test("only the privacy contact supersedes pending versions or changes what they will say", async () => {
  await published();
  const changed = await submit(
    APP,
    await submission(
      APP,
      [{ ...NEWSLETTER, text: "We send news, weekly." }, ANALYTICS, ACCOUNT],
      "editorial",
    ),
  );
  expect(changed.status).toBe(201);
  const pending = changed.body.policyVersions.map((record) => record.id);

  // Another administrator cannot replace what awaits the privacy contact's decision ...
  const assembled = await callAdmin<Refusal>(`/apps/${APP}/policy-versions`, {
    method: "POST",
    body: { tier: "editorial" },
    email: OTHER_ADMIN,
  });
  expect([assembled.status, assembled.body["code"]]).toEqual([403, "not_privacy_contact"]);
  const store = await testStore();
  for (const id of pending) {
    expect(await store.getPolicyVersion(id as Hash)).toMatchObject({ state: "pending" });
  }
  // ... nor change the values the next versions are rendered with.
  const settings = await callAdmin<Refusal>("/setup", {
    method: "PUT",
    body: { privacyContact: PRIVACY_CONTACT, variables: { "controller.name": "Somebody Else" } },
    email: OTHER_ADMIN,
  });
  expect([settings.status, settings.body["code"]]).toEqual([403, "not_privacy_contact"]);
  // Saving the settings unchanged is not a change.
  const unchanged = await callAdmin("/setup", {
    method: "PUT",
    body: { privacyContact: PRIVACY_CONTACT, variables: { "controller.name": "Example GmbH" } },
    email: OTHER_ADMIN,
  });
  expect(unchanged.status).toBe(200);

  const byContact = await callAdmin(`/apps/${APP}/policy-versions`, {
    method: "POST",
    body: { tier: "editorial" },
  });
  expect(byContact.status).toBe(201);
});

// --- The base of a change -----------------------------------------------------------------------

test("a check is given the manifest core will compare the next submission with", async () => {
  const path = buildPath(ROUTES.manifestBase, { app: APP });
  const base = async () =>
    (
      await callJson<{ hash: string | null; inForce: boolean; revisions: Record<string, number> }>(
        path,
        { as: APP },
      )
    ).body;
  expect(await base()).toEqual({ manifest: null, hash: null, inForce: true, revisions: {} });

  const first = await published();
  expect(await base()).toMatchObject({
    hash: first.manifest,
    inForce: true,
    revisions: { [`${APP}/newsletter`]: 1 },
  });

  // A change that is approved for next week: the published manifest is still the first one,
  // but core compares the next submission with the approved one.
  const next = await submission(
    APP,
    [{ ...NEWSLETTER, text: "We send news, weekly." }, ANALYTICS, ACCOUNT],
    "editorial",
  );
  const submitted = await submit(APP, {
    ...next,
    effectiveAt: new Date(Date.now() + 7 * 24 * 3_600_000).toISOString(),
  });
  expect(submitted.status).toBe(201);
  for (const record of submitted.body.policyVersions) {
    expect(
      (await callAdmin(`/policy-versions/${record.id}/approve`, { method: "POST" })).status,
    ).toBe(200);
  }
  expect(await base()).toMatchObject({ hash: submitted.body.manifest, inForce: false });
  expect(
    (await callJson<{ hash: string }>(buildPath(ROUTES.manifestCurrent, { app: APP }), { as: APP }))
      .body.hash,
  ).toBe(first.manifest);
  // Another app does not get it.
  await registerApp("app-b");
  expect((await call(path, { as: "app-b" })).status).toBe(403);
  expect((await call(path)).status).toBe(401);
});

// --- What the app and core must agree on ---------------------------------------------------------

test("the app is told what the deployment has enabled, its skew window, and when a switch changes", async () => {
  await published();
  const current = async () =>
    (
      await callJson<{ deployment: { enabledPurposes: string[]; skewWindowSeconds: number } }>(
        buildPath(ROUTES.manifestCurrent, { app: APP }),
        { as: APP },
      )
    ).body.deployment;
  expect(await current()).toEqual({
    // Required purposes are on; the optional newsletter was switched on by `published()`.
    enabledPurposes: [`${APP}/newsletter`, `${APP}/analytics`, `${APP}/account`],
    skewWindowSeconds: 300,
  });

  await controlApp(APP, { reset: true });
  await callAdmin("/purposes", {
    method: "PUT",
    body: { purpose: `${APP}/newsletter`, enabled: false },
  });
  expect((await current()).enabledPurposes).not.toContain(`${APP}/newsletter`);
  // The app is poked, so that it reads the switches again without waiting for its next sync.
  const poke = await waitForReceived(
    APP,
    (request) =>
      request.path === "/webhooks" &&
      request.body?.["type"] === "sync.poke" &&
      (request.body["subjects"] as unknown[]).length === 0,
  );
  expect(poke.body).toMatchObject({ type: "sync.poke", subjects: [] });
});
