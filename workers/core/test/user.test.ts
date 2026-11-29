import {
  buildPath,
  computeSyncState,
  ROUTES,
  SyncPokeWebhookSchema,
  verifyEventId,
} from "@consentedge/schema";
import type {
  EntitlementsResponse,
  Hash,
  ManifestSubmitResponse,
  Problem,
  StoredEvent,
  SubjectEventsResponse,
  SyncRootResponse,
} from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import type { ChoicesView } from "../src/user/choices.ts";
import {
  appToken,
  call,
  callAdmin,
  callJson,
  callUser,
  clearRecords,
  controlApp,
  identityToken,
  inSeconds,
  ORIGIN,
  registerApp,
  testStore,
  userSession,
  waitForReceived,
  type Identity,
} from "./support/harness.ts";
import {
  registerFullApp,
  release,
  setUp,
  submission,
  submit,
  type Declared,
} from "./support/policy.ts";

const APP = "app-user";
const PERSON = `person:${APP}/u1`;
const ORG = `org:${APP}/acme`;
const U1: Identity = { app: APP, user: "u1" };
/** u1 acting as an administrator of the organisation. */
const ORG_ADMIN: Identity = { app: APP, user: "u1", subject: ORG, org: ORG };

const DECLARED: Declared[] = [
  { name: "newsletter", instrument: "consent", text: "{{controller.name}} sends news." },
  { name: "account", instrument: "contract", text: "We run your account." },
  {
    name: "org-insights",
    instrument: "consent",
    class: "confidential",
    owner: "organisation",
    text: "We analyse your organisation's usage.",
  },
  {
    name: "hosting",
    instrument: "processor_agreement",
    owner: "organisation",
    text: "We process on your behalf.",
  },
  { name: "beta", instrument: "consent", text: "Beta features." },
];

/** The declarations with another text for the terms. */
function withAccountText(text: string): Declared[] {
  const declared = structuredClone(DECLARED);
  const account = declared.find((d) => d.name === "account");
  if (account) account.text = text;
  return declared;
}

type Refusal = Problem & Record<string, unknown>;

let released: ManifestSubmitResponse;

function versionOf(document: string) {
  const found = released.policyVersions.find((record) => record.version.document === document);
  if (!found) throw new Error(`No version of ${document}`);
  return found;
}

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerFullApp(APP);
  await setUp({ "controller.name": "Example GmbH" });
  released = await release(APP, await submission(APP, DECLARED, "additive"));
  for (const name of ["newsletter", "org-insights"]) {
    await callAdmin("/purposes", {
      method: "PUT",
      body: { purpose: `${APP}/${name}`, enabled: true },
    });
  }
});

async function entitlements(subject: string, org?: string): Promise<EntitlementsResponse> {
  const { body } = await callJson<EntitlementsResponse>(
    buildPath(ROUTES.entitlements, {}, { subject, org }),
    { as: APP },
  );
  return body;
}

async function eventsOf(subject: string): Promise<StoredEvent[]> {
  return (await testStore()).subjectEvents(APP, subject);
}

// --- Authentication (protocol §9) ------------------------------------------------------------

test("an identity token opens one session and is refused the second time", async () => {
  const token = await identityToken(U1);
  const opened = await callJson<{ token: string; expiresAt: string; subject: string }>(
    "/user/api/session",
    { method: "POST", token, protocol: null },
  );
  expect(opened.status).toBe(201);
  expect(opened.body).toMatchObject({
    app: APP,
    actor: PERSON,
    subject: PERSON,
    org: null,
    authority: ["consent.manage", "terms.accept", "data.request"],
  });
  expect(Date.parse(opened.body.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
  expect(opened.response.headers.get("cache-control")).toBe("no-store");

  const replay = await callJson<Refusal>("/user/api/session", {
    method: "POST",
    token,
    protocol: null,
  });
  expect([replay.status, replay.body["code"]]).toEqual([401, "replayed"]);

  // The session works for as many requests as the dashboard makes.
  for (let i = 0; i < 3; i++) {
    const session = await callUser<{ subject: string }>("/session", opened.body.token);
    expect([session.status, session.body.subject]).toEqual([200, PERSON]);
  }
});

test("only a valid identity token of a registered app opens a session", async () => {
  const open = (token: string | undefined) =>
    callJson<Refusal>("/user/api/session", { method: "POST", token, protocol: null });
  expect((await open(undefined)).body["code"]).toBe("missing_token");
  await registerApp("app-b");
  for (const [token, code] of [
    [await identityToken(U1, { exp: inSeconds(-600) }), "expired"],
    [await identityToken(U1, { exp: inSeconds(3600) }), "lifetime_too_long"],
    [await identityToken(U1, { aud: "https://other.example" }), "wrong_audience"],
    [await appToken(APP), "wrong_type"],
    // Signed by another app's key.
    [
      await appToken(APP, {}, { signedBy: "app-b", typ: "consentedge-identity+jwt" }),
      "unknown_key",
    ],
    ["not.a.token", "malformed"],
  ] as const) {
    const refused = await open(token);
    expect([refused.status, refused.body["code"]], code).toEqual([401, code]);
  }
  expect((await open(await identityToken(U1, { aud: ORIGIN }))).status).toBe(201);
  await (await testStore()).deleteApp(APP);
  expect((await open(await identityToken(U1))).body["code"]).toBe("unknown_app");
});

test("the user API takes core's session token and nothing else", async () => {
  const session = await userSession(U1);
  expect((await callUser("/choices", session)).status).toBe(200);
  for (const token of [
    await identityToken(U1),
    await appToken(APP),
    `${session.slice(0, -4)}AAAA`,
  ]) {
    expect((await callUser("/choices", token)).status).toBe(401);
  }
  expect((await call("/user/api/choices", { protocol: null })).status).toBe(401);
  // A session is not an app token: the app API refuses it.
  expect((await call("/v1/sync/root", { token: session })).status).toBe(401);
  expect((await call("/admin/api/session", { token: session, protocol: null })).status).toBe(401);
  // A session ends when the app is removed.
  await (await testStore()).deleteApp(APP);
  expect((await callUser("/choices", session)).status).toBe(401);
});

// --- Choices (legal rules C4, C5, C9) --------------------------------------------------------

test("choices list every purpose with its published text and the subject's state", async () => {
  const session = await userSession(U1);
  const { status, body } = await callUser<ChoicesView>("/choices", session);
  expect(status).toBe(200);
  expect(body.subject).toBe(PERSON);
  expect(body.manifest).toBe(released.manifest);
  const byName = Object.fromEntries(body.purposes.map((p) => [p.purpose.split("/")[1], p]));
  expect(byName["newsletter"]).toMatchObject({
    instrument: "consent",
    optional: true,
    enabled: true,
    entitled: false,
    reason: "consent_missing",
    grant: null,
    canChange: true,
    refusal: null,
    data: { "contact.email": ["use"] },
    recipients: [],
    retention: null,
    // The template variable was resolved when the version was created.
    section: { text: "Example GmbH sends news." },
  });
  expect(byName["account"]).toMatchObject({
    canChange: false,
    refusal: "not_consent",
    reason: "terms_not_accepted",
  });
  expect(byName["org-insights"]).toMatchObject({
    canChange: false,
    refusal: "organisation_required",
  });
  expect(byName["beta"]).toMatchObject({
    enabled: false,
    reason: "purpose_disabled",
    canChange: true,
  });
  expect(byName["hosting"]?.section?.text).toBe("We process on your behalf.");
  expect(body.prompts.map((prompt) => prompt.kind).toSorted()).toEqual([
    "acceptance",
    // One consent prompt: the organisation's purpose is not this person's to answer.
    "consent",
    "notice",
    "notice",
  ]);
});

test("granting and withdrawing records core events, pokes the app, and decides entitlements", async () => {
  const session = await userSession(U1);
  const purpose = `${APP}/newsletter`;
  const policy = versionOf("privacy_notice").id;
  const grantedAt = Date.now();
  const grant = await callUser<{ event: Hash }>("/choices", session, {
    body: { purpose, granted: true, policy, context: { locale: "de", region: "DE" } },
  });
  expect(grant.status).toBe(201);

  const [event] = await eventsOf(PERSON);
  expect(event).toMatchObject({
    id: grant.body.event,
    type: "granted",
    subject: PERSON,
    actor: PERSON,
    authority: ["consent.manage", "terms.accept", "data.request"],
    purpose,
    revision: 1,
    policy,
    origin: "core",
    context: { locale: "de", region: "DE" },
  });
  // The section the consent was given against is the one the manifest names.
  expect((event as { section?: string }).section).toMatch(/^sha256:/);
  expect(Date.parse(event?.occurredAt ?? "")).toBeGreaterThanOrEqual(grantedAt);
  expect(await verifyEventId(event as StoredEvent)).toBe(true);

  const poke = await waitForReceived(
    APP,
    (r) => r.body?.["type"] === "sync.poke" && JSON.stringify(r.body["subjects"]).includes(PERSON),
  );
  expect(poke.signature).toBe("ok");
  expect(v.is(SyncPokeWebhookSchema, poke.body)).toBe(true);
  expect(poke.body).toMatchObject({ subjects: [PERSON] });

  expect((await entitlements(PERSON)).decisions[0]).toMatchObject({ purpose, entitled: true });

  // The app finds the event in its sync, and core's digests match what the app computes.
  const synced = await callJson<SubjectEventsResponse>(
    buildPath(ROUTES.subjectEvents, { subject: PERSON }),
    { as: APP },
  );
  expect(synced.body.events.map((e) => e.id)).toEqual([grant.body.event]);
  const root = await callJson<SyncRootResponse>(ROUTES.syncRoot.path, { as: APP });
  const mine = await computeSyncState({ [PERSON]: synced.body.events.map((e) => e.id) });
  expect(root.body.root).toBe(mine.root);

  // Withdrawing is as easy, and works at once.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const withdraw = await callUser("/choices", session, { body: { purpose, granted: false } });
  expect(withdraw.status).toBe(201);
  expect((await eventsOf(PERSON)).map((e) => e.type)).toEqual(["granted", "withdrawn"]);
  expect((await entitlements(PERSON)).decisions[0]).toMatchObject({
    entitled: false,
    reason: "consent_withdrawn",
  });
  const { body } = await callUser<ChoicesView>("/choices", session);
  expect(body.purposes[0]?.grant).toMatchObject({ state: "withdrawn", revision: 1 });
  expect(body.prompts.filter((prompt) => prompt.kind === "consent")).toEqual([]);
});

test("a consent recorded without naming a version links to the privacy notice in force", async () => {
  const session = await userSession(U1);
  const grant = await callUser<{ event: Hash }>("/choices", session, {
    body: { purpose: `${APP}/newsletter`, granted: true },
  });
  expect(grant.status).toBe(201);
  const [event] = await eventsOf(PERSON);
  expect(event).toMatchObject({ type: "granted", policy: versionOf("privacy_notice").id });
  expect((event as { section?: string }).section).toMatch(/^sha256:/);
});

test("an organisation admin cannot consent for a member's personal data, and nobody for another person", async () => {
  const choose = async (identity: Identity, name: string, granted = true) => {
    const response = await callUser<Refusal>("/choices", await userSession(identity), {
      body: { purpose: `${APP}/${name}`, granted },
    });
    return [response.status, response.body["code"]];
  };
  // The organisation's admin, acting for the organisation, on a purpose about personal data.
  expect(await choose(ORG_ADMIN, "newsletter")).toEqual([403, "not_the_data_subject"]);
  expect(await choose(ORG_ADMIN, "newsletter", false)).toEqual([403, "not_the_data_subject"]);
  // One person for another.
  expect(await choose({ ...U1, subject: `person:${APP}/u2` }, "newsletter")).toEqual([
    403,
    "not_the_data_subject",
  ]);
  // A person for the organisation's own data.
  expect(await choose(U1, "org-insights")).toEqual([403, "organisation_required"]);
  // Without the authority the app must assert.
  expect(await choose({ ...U1, authority: ["terms.accept"] }, "newsletter")).toEqual([
    403,
    "missing_authority",
  ]);
  expect(await choose({ ...ORG_ADMIN, authority: ["terms.accept"] }, "org-insights")).toEqual([
    403,
    "missing_authority",
  ]);
  // Consent is asked for consent purposes only, and a device has no actor.
  expect(await choose(U1, "account")).toEqual([403, "not_consent"]);
  expect(await choose({ ...U1, subject: "device:d1" }, "newsletter")).toEqual([
    403,
    "device_subject",
  ]);
  expect(await choose(U1, "nope")).toEqual([404, undefined]);
  expect(await eventsOf(PERSON)).toEqual([]);
  expect(await eventsOf(ORG)).toEqual([]);

  // What is theirs to decide, they decide: the organisation's data by its admin.
  expect((await choose(ORG_ADMIN, "org-insights"))[0]).toBe(201);
  expect(await eventsOf(ORG)).toEqual([
    expect.objectContaining({ type: "granted", subject: ORG, actor: PERSON, origin: "core" }),
  ]);
  // A member's own consent stays with the member, also when they act within the organisation.
  expect((await choose({ ...U1, org: ORG }, "newsletter"))[0]).toBe(201);
  // The organisation's grant is not the person's consent: both must hold.
  const decided = await entitlements(PERSON, ORG);
  expect(decided.decisions.find((d) => d.purpose.endsWith("/newsletter"))).toMatchObject({
    entitled: false,
    party: "organisation",
  });
});

test("a purpose the deployment switched off cannot be granted but can be withdrawn", async () => {
  const session = await userSession(U1);
  const purpose = `${APP}/beta`;
  const refused = await callUser<Refusal>("/choices", session, {
    body: { purpose, granted: true },
  });
  expect([refused.status, refused.body["code"]]).toEqual([409, "purpose_disabled"]);
  expect((await callUser("/choices", session, { body: { purpose, granted: false } })).status).toBe(
    201,
  );
  // The version a choice refers to must be a published one of this app.
  const unknownPolicy = await callUser("/choices", session, {
    body: { purpose: `${APP}/newsletter`, granted: true, policy: `sha256:${"0".repeat(64)}` },
  });
  expect(unknownPolicy.status).toBe(404);
  for (const body of [
    { purpose },
    { purpose, granted: "yes" },
    { purpose, granted: true, note: "x" },
  ]) {
    expect((await callUser("/choices", session, { body })).status).toBe(400);
  }
});

// --- Documents and versions (protocol §5) ----------------------------------------------------

test("documents are shown as published, with their text, history and acceptance state", async () => {
  const session = await userSession(U1);
  type Doc = {
    id: string;
    document: string;
    revision: number;
    acceptance: string;
    sections: { text: string }[];
  };
  const { body } = await callUser<{ documents: Doc[] }>("/documents", session);
  expect(body.documents.map((d) => d.document)).toEqual([
    "privacy_notice",
    "processing_agreement",
    "terms",
  ]);
  const terms = body.documents.find((d) => d.document === "terms");
  expect(terms).toMatchObject({
    id: versionOf("terms").id,
    revision: 1,
    acceptance: "none",
    sections: [{ text: "We run your account." }],
  });
  expect(body.documents[0]?.sections.map((s) => s.text)).toEqual([
    "Example GmbH sends news.",
    "We run your account.",
    // Not about a document of its own, so it is part of the privacy notice.
    "We analyse your organisation's usage.",
    "We process on your behalf.",
    "Beta features.",
  ]);

  // A new version of the terms is published; the old one stays readable.
  const next = await release(
    APP,
    await submission(APP, withAccountText("We run your account, better."), "editorial"),
  );
  const newTerms = next.policyVersions.find((r) => r.version.document === "terms");
  const history = await callUser<{ versions: { id: string; tier: string; revision: number }[] }>(
    "/documents/terms/versions",
    session,
  );
  expect(history.body.versions).toEqual([
    expect.objectContaining({ id: newTerms?.id, tier: "editorial", revision: 1 }),
    expect.objectContaining({ id: versionOf("terms").id, tier: "additive", revision: 1 }),
  ]);
  expect(
    (await callUser<{ versions: unknown[] }>("/documents/terms/versions?locale=de", session)).body
      .versions,
  ).toEqual([]);

  const old = await callUser<{ policyVersion: { sections: { text: string }[] } }>(
    `/policy-versions/${encodeURIComponent(versionOf("terms").id)}`,
    session,
  );
  expect(old.body.policyVersion.sections).toEqual([
    expect.objectContaining({ text: "We run your account." }),
  ]);
  const current = await callUser<{ documents: Doc[] }>("/documents?locale=fr&region=FR", session);
  expect(current.body.documents.find((d) => d.document === "terms")?.id).toBe(newTerms?.id);

  // What is not published is not shown: a pending version, and another app's.
  const pending = await submit(APP, await submission(APP, [DECLARED[0]!], "editorial"));
  const pendingId = pending.body.policyVersions[0]?.id ?? "";
  expect(
    (await callUser(`/policy-versions/${encodeURIComponent(pendingId)}`, session)).status,
  ).toBe(404);
  await registerApp("app-b");
  const other = await userSession({ app: "app-b", user: "u1" });
  expect(
    (await callUser(`/policy-versions/${encodeURIComponent(versionOf("terms").id)}`, other)).status,
  ).toBe(404);
  expect((await callUser<{ documents: unknown[] }>("/documents", other)).body.documents).toEqual(
    [],
  );
});

test("accepting a document records the acceptance at the document's revision", async () => {
  const session = await userSession(U1);
  const terms = versionOf("terms");
  const accepted = await callUser<{ event: Hash; revision: number }>("/acceptances", session, {
    body: { policy: terms.id },
  });
  expect(accepted.status).toBe(201);
  expect(await eventsOf(PERSON)).toEqual([
    expect.objectContaining({
      type: "accepted",
      document: "terms",
      policy: terms.id,
      revision: 1,
      actor: PERSON,
      origin: "core",
    }),
  ]);
  expect(
    (await entitlements(PERSON)).decisions.find((d) => d.purpose.endsWith("/account")),
  ).toMatchObject({
    entitled: true,
  });
  const { body } = await callUser<{ documents: { document: string; acceptance: string }[] }>(
    "/documents",
    session,
  );
  expect(body.documents.find((d) => d.document === "terms")?.acceptance).toBe("accepted");

  // An organisation admin accepts the processing agreement on the organisation's behalf.
  const admin = await userSession(ORG_ADMIN);
  const agreement = versionOf("processing_agreement");
  expect((await callUser("/acceptances", admin, { body: { policy: agreement.id } })).status).toBe(
    201,
  );
  expect(
    (await entitlements(PERSON, ORG)).decisions.find((d) => d.purpose.endsWith("/hosting")),
  ).toMatchObject({
    entitled: true,
  });

  // Not without the authority, not for someone else, not a version that is no longer in force.
  const refusedFor = async (identity: Identity, policy: string) => {
    const response = await callUser<Refusal>("/acceptances", await userSession(identity), {
      body: { policy },
    });
    return [response.status, response.body["code"]];
  };
  expect(await refusedFor({ ...U1, authority: ["consent.manage"] }, terms.id)).toEqual([
    403,
    "missing_authority",
  ]);
  expect(await refusedFor({ ...U1, subject: `person:${APP}/u2` }, terms.id)).toEqual([
    403,
    "not_the_data_subject",
  ]);
  expect(await refusedFor(U1, `sha256:${"0".repeat(64)}`)).toEqual([404, undefined]);
  await release(APP, await submission(APP, withAccountText("New terms."), "breaking"));
  expect(await refusedFor({ app: APP, user: "u3" }, terms.id)).toEqual([409, "superseded"]);
});

test("a notice shown in the dashboard is recorded and not asked for again", async () => {
  const session = await userSession(U1);
  const notice = versionOf("privacy_notice");
  const before = (await callUser<ChoicesView>("/choices", session)).body.prompts;
  expect(before).toContainEqual({ kind: "notice", document: "privacy_notice", policy: notice.id });
  expect((await callUser("/notices", session, { body: { policy: notice.id } })).status).toBe(201);
  expect(await eventsOf(PERSON)).toEqual([
    expect.objectContaining({ type: "notice_shown", document: "privacy_notice", origin: "core" }),
  ]);
  const after = (await callUser<ChoicesView>("/choices", session)).body.prompts;
  expect(after.filter((p) => p.kind === "notice" && p.document === "privacy_notice")).toEqual([]);
});

test("a user reads their own records and no one else's", async () => {
  const session = await userSession(U1);
  await callUser("/choices", session, { body: { purpose: `${APP}/newsletter`, granted: true } });
  await callUser("/choices", await userSession({ app: APP, user: "u2" }), {
    body: { purpose: `${APP}/newsletter`, granted: true },
  });
  const { body } = await callUser<{ subject: string; events: StoredEvent[] }>("/records", session);
  expect(body.subject).toBe(PERSON);
  expect(body.events.map((event) => event.subject)).toEqual([PERSON]);
});
