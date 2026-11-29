import { buildPath, hashSection, problemCode, ROUTES } from "@consentedge/schema";
import type { EntitlementsResponse, Hash, Problem } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import type { PolicyVersionRow, Store } from "../src/store/index.ts";
import {
  appToken,
  call,
  callAdmin,
  callJson,
  ciToken,
  clearRecords,
  controlApp,
  inSeconds,
  oidcToken,
  ORIGIN,
  OTHER_ADMIN,
  received,
  registerApp,
  testStore,
  waitForReceived,
} from "./support/harness.ts";
import {
  approve,
  registerFullApp,
  release,
  schedule,
  setUp,
  submission,
  submit,
  type Declared,
} from "./support/policy.ts";

const APP = "app-policy";
const NEWSLETTER: Declared = { name: "newsletter", instrument: "consent", text: "We send news." };
const ACCOUNT: Declared = { name: "account", instrument: "contract", text: "We run your account." };

let store: Store;

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerFullApp(APP);
  await setUp({ "controller.name": "Example GmbH" });
  store = await testStore();
});

type Refusal = Problem & Record<string, unknown>;

async function refusal(body: unknown, token?: string): Promise<{ status: number; body: Refusal }> {
  const result = await submit(APP, body, token);
  return { status: result.status, body: result.body as unknown as Refusal };
}

async function versions(filter: Parameters<Store["findPolicyVersions"]>[0] = {}) {
  return store.findPolicyVersions({ app: APP, ...filter });
}

function byDocument<R extends { version: { document: string } }>(
  rows: readonly R[],
  document: string,
): R[] {
  return rows.filter((row) => row.version.document === document);
}

// --- CI authentication (protocol §9) -------------------------------------------------------

test("a submission needs a CI token of a trusted repository, ref and environment", async () => {
  const body = await submission(APP, [NEWSLETTER], "additive");
  const path = buildPath(ROUTES.manifestSubmit, { app: APP });

  const none = await callJson<Refusal>(path, { body });
  expect([none.status, none.body["code"]]).toEqual([401, "missing_token"]);

  for (const [claims, code] of [
    [{ iss: "https://elsewhere.test" }, "wrong_issuer"],
    [{ aud: "https://other.example" }, "wrong_audience"],
    [{ exp: inSeconds(-600) }, "expired"],
  ] as const) {
    const refused = await refusal(body, await ciToken(claims));
    expect([refused.status, refused.body["code"]], code).toEqual([401, code]);
  }
  const unknownKey = await refusal(
    body,
    await oidcToken(
      "admin",
      {
        iss: "https://ci.test",
        aud: ORIGIN,
        repository: "acme/app",
        ref: "refs/heads/main",
        exp: inSeconds(60),
      },
      { kid: "ci-key" },
    ),
  );
  expect([unknownKey.status, unknownKey.body["code"]]).toEqual([401, "bad_signature"]);
  const noClaims = await refusal(
    body,
    await oidcToken("ci", { iss: "https://ci.test", aud: ORIGIN, exp: inSeconds(60) }),
  );
  expect([noClaims.status, noClaims.body["code"]]).toEqual([401, "invalid_claims"]);

  for (const claims of [{ repository: "mallory/app" }, { ref: "refs/heads/feature" }]) {
    const refused = await refusal(body, await ciToken(claims));
    expect([refused.status, refused.body["code"]]).toEqual([403, "untrusted_workflow"]);
  }
  // The repository is compared without case, as GitHub does.
  expect((await submit(APP, body, await ciToken({ repository: "ACME/App" }))).status).toBe(201);

  // A rule that names an environment demands it.
  await registerApp(APP, undefined, {
    ciTrust: [{ repository: "acme/app", ref: "refs/heads/main", environment: "production" }],
  });
  expect((await refusal(body)).status).toBe(403);
  expect((await refusal(body, await ciToken({ environment: "staging" }))).status).toBe(403);

  // An app token is not a CI token, and an unknown app is not found.
  const asApp = await refusal(body, await appToken(APP));
  expect(asApp.status).toBe(401);
  const unknown = await call(buildPath(ROUTES.manifestSubmit, { app: "nope" }), {
    body,
    token: await ciToken(),
  });
  expect(unknown.status).toBe(404);
  expect(await versions({ state: "pending" })).toHaveLength(1);
});

test("the published manifest is readable by CI and by the app itself, by nobody else", async () => {
  const path = buildPath(ROUTES.manifestCurrent, { app: APP });
  expect((await call(path, { as: APP })).status).toBe(404);
  const released = await release(APP, await submission(APP, [NEWSLETTER], "additive"));
  for (const token of [await ciToken(), await appToken(APP)]) {
    const { status, body } = await callJson<{ hash: Hash; publishedAt: string }>(path, { token });
    expect(status).toBe(200);
    expect(body.hash).toBe(released.manifest);
  }
  await registerApp("app-b");
  expect((await call(path, { as: "app-b" })).status).toBe(403);
  expect((await call(path, { token: await ciToken({ repository: "mallory/app" }) })).status).toBe(
    403,
  );
  expect((await call(path)).status).toBe(401);
});

// --- Validation (protocol §3, §4, §10) -------------------------------------------------------

test("a malformed or inconsistent submission is refused and leaves nothing behind", async () => {
  const good = await submission(APP, [NEWSLETTER], "additive");

  const malformed = await refusal({
    ...good,
    manifest: {
      ...good.manifest,
      purposes: [{ ...good.manifest.purposes[0], class: "secret-value" }],
    },
  });
  expect(malformed.status).toBe(422);
  expect(problemCode(malformed.body)).toBe("invalid_manifest");
  expect(JSON.stringify(malformed.body)).not.toContain("secret-value");
  expect(malformed.body["issues"]).toEqual([
    expect.objectContaining({ code: "schema", path: "manifest.purposes.0.class" }),
  ]);

  const foreign = await refusal(await submission("app-b", [NEWSLETTER], "additive"));
  expect([foreign.status, foreign.body["code"]]).toEqual([422, "app_mismatch"]);

  const tampered = await refusal({
    ...good,
    sections: [{ hash: good.sections[0]?.hash, text: "We send news and sell your address." }],
  });
  expect([tampered.status, tampered.body["code"]]).toEqual([422, "section_hash_mismatch"]);

  const withoutText = await refusal({ ...good, sections: [] });
  expect([withoutText.status, withoutText.body["code"]]).toEqual([422, "missing_section"]);
  expect(withoutText.body["sections"]).toEqual([good.sections[0]?.hash]);

  const noSection = await refusal(
    await submission(APP, [{ name: "invoices", instrument: "legal_obligation" }], "additive"),
  );
  expect([noSection.status, noSection.body["code"]]).toEqual([422, "no_document"]);

  // A consent is given against a text: a consent purpose without a section is not valid.
  const consentWithoutText = await refusal(
    await submission(APP, [ACCOUNT, { name: "newsletter", instrument: "consent" }], "additive"),
  );
  expect([consentWithoutText.status, consentWithoutText.body["code"]]).toEqual([422, "invalid"]);
  expect(consentWithoutText.body["issues"]).toEqual([
    expect.objectContaining({
      code: "consent_without_section",
      path: "manifest.purposes.1.section",
    }),
  ]);

  const unresolved = await refusal(
    await submission(
      APP,
      [{ name: "newsletter", instrument: "consent", text: "Write to {{ controller.email }}." }],
      "additive",
    ),
  );
  expect([unresolved.status, unresolved.body["code"]]).toEqual([422, "unresolved_variable"]);
  expect(unresolved.body["variables"]).toEqual(["controller.email"]);

  const notJson = await call(buildPath(ROUTES.manifestSubmit, { app: APP }), {
    rawBody: "{",
    token: await ciToken(),
  });
  expect(notJson.status).toBe(400);

  expect(await versions()).toEqual([]);
  expect(await store.knownPurposes(APP, [`${APP}/newsletter`])).toEqual(new Set());
});

test("section text is normalised before it is hashed and stored", async () => {
  const text = "Line one.  \r\nLine two.\n\n";
  const hash = await hashSection(text);
  const body = await submission(APP, [{ ...NEWSLETTER, text }], "additive");
  expect(body.sections[0]?.hash).toBe(hash);
  expect((await submit(APP, body)).status).toBe(201);
  expect((await store.getSections([hash]))[0]).toMatchObject({
    text: "Line one.\nLine two.",
    owner: "app",
    app: APP,
    source: null,
  });
});

test("the revision rules of the tier check are enforced", async () => {
  await release(APP, await submission(APP, [NEWSLETTER], "additive"));
  // A new recipient on a consent purpose is breaking and must raise the revision.
  const widened = { ...NEWSLETTER, recipients: ["mailservice"] };
  const unraised = await refusal(await submission(APP, [widened], "breaking"));
  expect([unraised.status, unraised.body["code"]]).toEqual([422, "revision_rule"]);
  expect(unraised.body["errors"]).toEqual([
    expect.objectContaining({ code: "breaking_without_revision" }),
  ]);
  // Raising a revision without a breaking change is refused as well.
  const idle = await refusal(await submission(APP, [{ ...NEWSLETTER, revision: 2 }], "breaking"));
  expect(idle.body["errors"]).toEqual([
    expect.objectContaining({ code: "revision_raised_without_breaking_change" }),
  ]);
});

// --- Assembly (protocol §5) -----------------------------------------------------------------

test("documents follow from instruments, and a version lists its sections in order", async () => {
  const hosting: Declared = {
    name: "hosting",
    instrument: "processor_agreement",
    class: "confidential",
    owner: "organisation",
    text: "We process on your behalf.",
  };
  const { policyVersions } = await release(
    APP,
    await submission(APP, [NEWSLETTER, ACCOUNT, hosting], "additive"),
  );
  const documents = Object.fromEntries(
    policyVersions.map((record) => [record.version.document, record.version.sections]),
  );
  const [news, account, host] = await Promise.all(
    [NEWSLETTER, ACCOUNT, hosting].map((d) => hashSection(d.text ?? "")),
  );
  expect(documents).toEqual({
    // Every purpose with personal data, whatever its instrument, in manifest order.
    privacy_notice: [news, account],
    terms: [account],
    // Confidential, not personal: only in the document its instrument is about.
    processing_agreement: [host],
  });
});

test("template variables are resolved when the version is created, never later", async () => {
  const text = "The controller is {{controller.name}} ({{ app.id }}).";
  const raw = await hashSection(text);
  const { policyVersions } = await release(
    APP,
    await submission(APP, [{ ...NEWSLETTER, text }], "additive"),
  );
  const [rendered] = policyVersions[0]?.version.sections ?? [];
  expect(rendered).not.toBe(raw);
  const [section] = await store.getSections([rendered as Hash]);
  expect(section).toMatchObject({
    text: `The controller is Example GmbH (${APP}).`,
    source: raw,
    owner: "app",
  });
  expect(rendered).toBe(await hashSection(section?.text ?? ""));

  // The controller is renamed. The published version keeps its text.
  await setUp({ "controller.name": "Example AG" });
  const detail = await callAdmin<{ policyVersion: { sections: { text: string }[] } }>(
    `/policy-versions/${encodeURIComponent(policyVersions[0]?.id ?? "")}`,
  );
  expect(detail.body.policyVersion.sections[0]?.text).toContain("Example GmbH");

  // New versions are assembled on request, and need approval like any other.
  const assembled = await callAdmin<{ policyVersions: PolicyVersionRow[] }>(
    `/apps/${APP}/policy-versions`,
    { method: "POST", body: { tier: "editorial" } },
  );
  expect(assembled.status).toBe(201);
  const [next] = assembled.body.policyVersions;
  expect(next).toMatchObject({ state: "pending", tier: "editorial", revision: 1 });
  const [text2] = await store.getSections(next?.version.sections ?? []);
  expect(text2?.text).toContain("Example AG");
});

test("a version exists per locale and region of the deployment, with the sections that match", async () => {
  await callAdmin("/setup", {
    method: "PUT",
    body: {
      privacyContact: "privacy@example.org",
      locales: ["en", "de"],
      regions: ["EU", "US-CA"],
    },
  });
  const german: Declared = {
    name: "werbung",
    instrument: "consent",
    text: "Wir werben.",
    locale: "de",
  };
  const { body } = await submit(APP, await submission(APP, [NEWSLETTER, german], "additive"));
  const variants = body.policyVersions.map(
    ({ version }) => `${version.locale}/${version.region}:${version.sections.length}`,
  );
  expect(variants.toSorted()).toEqual(["de/EU:2", "de/US-CA:2", "en/EU:1", "en/US-CA:1"]);
});

test("deployer sections go before or after the app's, where their placement says", async () => {
  const place = (body: Record<string, unknown>) =>
    callAdmin<{ section: { id: string; hash: Hash; variables: string[] } }>("/sections", {
      method: "POST",
      body,
    });
  const intro = await place({
    document: "privacy_notice",
    text: "{{controller.name}} is the controller.",
    position: "before",
  });
  expect(intro.status).toBe(201);
  expect(intro.body.section.variables).toEqual(["controller.name"]);
  const rights = await place({ document: "privacy_notice", text: "Your rights.", sort: 2 });
  const contact = await place({ document: "privacy_notice", text: "Contact us.", sort: 1 });
  await place({ document: "privacy_notice", text: "Nur deutsch.", locale: "de" });
  await place({ document: "privacy_notice", text: "For another app.", app: "app-b" });
  const imprint = await place({ document: "imprint", text: "Example GmbH, Berlin." });

  const { policyVersions } = await release(APP, await submission(APP, [NEWSLETTER], "additive"));
  const notice = byDocument(policyVersions, "privacy_notice")[0];
  const texts = (await store.getSections(notice?.version.sections ?? [])).reduce(
    (map, section) => map.set(section.hash, section),
    new Map<string, { text: string; owner: string }>(),
  );
  expect(notice?.version.sections.map((hash) => texts.get(hash)?.text)).toEqual([
    "Example GmbH is the controller.",
    "We send news.",
    "Contact us.",
    "Your rights.",
  ]);
  expect(texts.get(notice?.version.sections[0] ?? "")?.owner).toBe("deployer");
  // A document may consist of deployer sections alone.
  expect(byDocument(policyVersions, "imprint")[0]?.version.sections).toEqual([
    imprint.body.section.hash,
  ]);

  // Editing a placement does not touch what is published.
  const edited = await callAdmin(`/sections/${rights.body.section.id}`, {
    method: "PUT",
    body: { document: "privacy_notice", text: "Your rights, in full.", sort: 2 },
  });
  expect(edited.status).toBe(200);
  expect(
    (await callAdmin(`/sections/${contact.body.section.id}`, { method: "DELETE" })).status,
  ).toBe(204);
  expect(
    (await callAdmin(`/sections/${contact.body.section.id}`, { method: "DELETE" })).status,
  ).toBe(404);
  const listed = await callAdmin<{ sections: { text: string }[] }>("/sections");
  expect(listed.body.sections.map((s) => s.text)).not.toContain("Contact us.");
  expect((await store.getPolicyVersion(notice?.id as Hash))?.version.sections).toHaveLength(4);
});

// --- Lifecycle (protocol §5) -----------------------------------------------------------------

test("a version is approved or rejected once, by the privacy contact, and a published one never changes", async () => {
  const act = (id: string | undefined, action: string, email?: string) =>
    callAdmin<Refusal & { policyVersion: PolicyVersionRow }>(
      `/policy-versions/${encodeURIComponent(id ?? "")}/${action}`,
      { method: "POST", ...(email === undefined ? {} : { email }) },
    );

  const first = await submit(APP, await submission(APP, [ACCOUNT], "additive"));
  const terms = byDocument(first.body.policyVersions, "terms")[0];
  expect((await act(terms?.id, "reject", OTHER_ADMIN)).status).toBe(403);
  const rejected = await act(terms?.id, "reject");
  expect(rejected.body.policyVersion).toMatchObject({
    state: "rejected",
    rejectedBy: "privacy@example.org",
  });
  for (const action of ["approve", "reject"]) {
    const again = await act(terms?.id, action);
    expect([again.status, problemCode(again.body)]).toEqual([409, "invalid_transition"]);
  }

  const second = await submit(
    APP,
    await submission(APP, [NEWSLETTER], "additive", { commit: "5a1c2ab" }),
  );
  const notice = byDocument(second.body.policyVersions, "privacy_notice")[0];
  expect((await act(notice?.id, "approve")).status).toBe(200);
  // An approved version cannot be rejected, nor approved twice.
  expect((await act(notice?.id, "reject")).status).toBe(409);
  expect((await act(notice?.id, "approve")).status).toBe(409);

  expect((await schedule()).published).toEqual([notice?.id]);
  const before = await store.getPolicyVersion(notice?.id as Hash);
  for (const action of ["approve", "reject"])
    expect((await act(notice?.id, action)).status).toBe(409);
  expect(await store.getPolicyVersion(notice?.id as Hash)).toEqual(before);
  expect((await schedule()).published).toEqual([]);

  expect((await act(`sha256:${"0".repeat(64)}`, "approve")).status).toBe(404);
  expect((await act("nonsense", "approve")).status).toBe(400);
});

// --- A submission comes into force as a whole, or not at all --------------------------------

const WIDER_NEWSLETTER: Declared = {
  ...NEWSLETTER,
  text: "We send news and share your address with ad networks.",
  revision: 2,
  recipients: ["adnet"],
};

async function widen() {
  await release(APP, await submission(APP, [NEWSLETTER, ACCOUNT], "additive"));
  const inForce = await store.getPublishedManifest(APP);
  const change = await submit(
    APP,
    await submission(
      APP,
      [WIDER_NEWSLETTER, { ...ACCOUNT, text: "We run your account. (reworded)" }],
      "breaking",
      { commit: "5a5a5a5" },
    ),
  );
  expect(change.status).toBe(201);
  return {
    inForce,
    change: change.body,
    notice: byDocument(change.body.policyVersions, "privacy_notice")[0]?.id as Hash,
    terms: byDocument(change.body.policyVersions, "terms")[0]?.id as Hash,
  };
}

test("a manifest does not come into force while a version of its submission awaits approval", async () => {
  const { inForce, change, notice, terms } = await widen();
  await approve([terms]);
  expect((await schedule()).published).toEqual([]);
  expect((await store.getPublishedManifest(APP))?.hash).toBe(inForce?.hash);
  expect(await store.getPolicyVersion(terms)).toMatchObject({ state: "approved" });

  // With the last approval the whole submission comes into force at once.
  await approve([notice]);
  expect((await schedule()).published.toSorted()).toEqual([notice, terms].toSorted());
  expect((await store.getPublishedManifest(APP))?.hash).toBe(change.manifest);
});

test("a rejected version rejects its submission: nothing of it comes into force", async () => {
  const { inForce, notice, terms } = await widen();
  await approve([terms]);
  const rejected = await callAdmin(`/policy-versions/${encodeURIComponent(notice)}/reject`, {
    method: "POST",
  });
  expect(rejected.status).toBe(200);
  expect((await schedule()).published).toEqual([]);
  const now = await store.getPublishedManifest(APP);
  expect(now?.hash).toBe(inForce?.hash);
  expect(now?.manifest.purposes.find((p) => p.id.endsWith("/newsletter"))).toMatchObject({
    revision: 1,
    recipients: [],
  });
  expect(await versions({ state: "published", manifest: now?.hash as Hash })).toHaveLength(2);

  // The next change is compared with what is in force, not with the rejected submission.
  const next = await submit(
    APP,
    await submission(APP, [NEWSLETTER, { ...ACCOUNT, text: "We run it." }], "editorial", {
      commit: "6b6b6b6",
    }),
  );
  expect([next.status, next.body.tier.minimum]).toEqual([201, "editorial"]);
});

test("rejecting one version rejects what awaits a decision with it; the rest cannot be approved", async () => {
  const { notice, terms } = await widen();
  await callAdmin(`/policy-versions/${encodeURIComponent(notice)}/reject`, { method: "POST" });
  expect(await store.getPolicyVersion(terms)).toMatchObject({
    state: "rejected",
    rejectedBy: "privacy@example.org",
  });
  const late = await callAdmin<Refusal>(`/policy-versions/${encodeURIComponent(terms)}/approve`, {
    method: "POST",
  });
  expect(late.status).toBe(409);
});

test("a superseded version blocks the approved rest of its submission", async () => {
  const { inForce, terms } = await widen();
  await approve([terms]);
  // A newer submission replaces the pending privacy notice before anyone decided on it.
  const newer = await submit(
    APP,
    await submission(APP, [NEWSLETTER, { ...ACCOUNT, text: "We run it." }], "editorial", {
      commit: "7c7c7c7",
    }),
  );
  // Its base is what is in force: the half-approved submission will never be.
  expect([newer.status, newer.body.tier.minimum]).toEqual([201, "editorial"]);
  expect((await schedule()).published).toEqual([]);
  expect((await store.getPublishedManifest(APP))?.hash).toBe(inForce?.hash);
});

test("a publication that fails half-way is completed by the next run", async () => {
  const { env } = await import("cloudflare:workers");
  const { publishDue } = await import("../src/policy/lifecycle.ts");
  const { change, notice, terms } = await widen();
  await approve([notice, terms]);
  // The queue is down: the state is written, the announcement fails.
  const down = { send: () => Promise.reject(new Error("queue unavailable")) };
  await expect(publishDue(store, down, Date.now() + 1000)).rejects.toThrow("queue unavailable");
  // Versions, manifest and purpose settings went in together.
  expect((await store.getPublishedManifest(APP))?.hash).toBe(change.manifest);
  expect(await versions({ unannounced: true })).toHaveLength(2);

  expect(await publishDue(store, env.WEBHOOK_QUEUE, Date.now() + 2000)).toEqual([]);
  expect(await versions({ unannounced: true })).toEqual([]);
  for (const id of [notice, terms]) {
    const webhook = await waitForReceived(APP, (r) => r.body?.["policy"] === id);
    expect(webhook.body).toMatchObject({ type: "policy.published", tier: "breaking" });
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  const ids = new Set<unknown>([notice, terms]);
  expect(
    (await received(APP)).filter(
      (r) => r.body?.["type"] === "policy.published" && ids.has(r.body["policy"]),
    ),
  ).toHaveLength(2);
});

test("a purpose that was removed cannot come back at a revision it had before", async () => {
  const consent3: Declared = { ...NEWSLETTER, revision: 3 };
  await release(APP, await submission(APP, [consent3, ACCOUNT], "additive"));
  await release(APP, await submission(APP, [ACCOUNT], "editorial", { commit: "5a5a5a5" }));
  expect((await store.getPublishedManifest(APP))?.manifest.purposes).toHaveLength(1);
  expect(await store.publishedRevisions(APP)).toEqual({
    [`${APP}/newsletter`]: 3,
    [`${APP}/account`]: 1,
  });

  const wider = { ...consent3, recipients: ["adnet"], text: "News, shared with ad networks." };
  const back = await refusal(
    await submission(APP, [ACCOUNT, wider], "additive", { commit: "6b6b6b6" }),
  );
  expect([back.status, back.body["code"]]).toEqual([422, "revision_rule"]);
  expect(back.body["errors"]).toEqual([
    expect.objectContaining({ code: "revision_not_above_history" }),
  ]);
  const declaredLow = await refusal(
    await submission(APP, [ACCOUNT, { ...wider, revision: 4 }], "additive", { commit: "6b6b6b6" }),
  );
  expect([declaredLow.status, problemCode(declaredLow.body)]).toEqual([422, "tier_too_low"]);
  const raised = await submit(
    APP,
    await submission(APP, [ACCOUNT, { ...wider, revision: 4 }], "breaking", { commit: "6b6b6b6" }),
  );
  expect(raised.status).toBe(201);

  // The published manifest tells a check the same history.
  const current = await callJson<{ revisions: Record<string, number> }>(
    buildPath(ROUTES.manifestCurrent, { app: APP }),
    { token: await ciToken() },
  );
  expect(current.body.revisions[`${APP}/newsletter`]).toBe(3);
});

test("without a privacy contact nothing can be approved", async () => {
  const { body } = await submit(APP, await submission(APP, [NEWSLETTER], "additive"));
  await clearSettings();
  const refused = await callAdmin<Refusal>(
    `/policy-versions/${encodeURIComponent(body.policyVersions[0]?.id ?? "")}/approve`,
    { method: "POST" },
  );
  expect([refused.status, refused.body["code"]]).toEqual([403, "privacy_contact_missing"]);
});

async function clearSettings(): Promise<void> {
  const { env } = await import("cloudflare:workers");
  await env.DB.exec("DELETE FROM settings");
}

test("a newer submission supersedes pending versions; approved ones stay and become the base", async () => {
  const first = await submit(APP, await submission(APP, [NEWSLETTER], "additive"));
  const second = await submit(
    APP,
    await submission(APP, [NEWSLETTER, ACCOUNT], "additive", { commit: "5a1c2ab" }),
  );
  expect(await store.getPolicyVersion(first.body.policyVersions[0]?.id as Hash)).toMatchObject({
    state: "rejected",
    rejectedBy: "superseded",
  });
  expect(second.body.policyVersions).toHaveLength(2);

  // Approved for a date two days ahead.
  const inTwoDays = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const third = await submit(
    APP,
    await submission(APP, [NEWSLETTER], "additive", { effectiveAt: inTwoDays }),
  );
  expect(third.body.policyVersions[0]?.version.effectiveAt).toBe(inTwoDays);
  await approve(third.body.policyVersions.map((record) => record.id));

  // The next change is compared with the approved manifest, not with nothing: only a text changed.
  const fourth = await submit(
    APP,
    await submission(APP, [{ ...NEWSLETTER, text: "We send news, monthly." }], "editorial", {
      commit: "6a1c2ab",
    }),
  );
  expect(fourth.status).toBe(201);
  expect(fourth.body.tier.minimum).toBe("editorial");
  // It cannot take effect before the change it builds on.
  expect(fourth.body.policyVersions[0]?.version.effectiveAt).toBe(inTwoDays);
  expect(await store.getPolicyVersion(third.body.policyVersions[0]?.id as Hash)).toMatchObject({
    state: "approved",
  });

  // Both are published in the order they were made; the later manifest is the one in force.
  await approve(fourth.body.policyVersions.map((record) => record.id));
  const report = await schedule(Date.parse(inTwoDays));
  expect(report.published).toEqual([
    third.body.policyVersions[0]?.id,
    fourth.body.policyVersions[0]?.id,
  ]);
  expect((await store.getPublishedManifest(APP))?.hash).toBe(fourth.body.manifest);
});

test("submitting the manifest in force again creates nothing", async () => {
  const body = await submission(APP, [NEWSLETTER], "additive");
  const released = await release(APP, body);
  const again = await submit(APP, body);
  expect(again.status).toBe(200);
  expect(again.body.policyVersions.map((record) => [record.id, record.state])).toEqual([
    [released.policyVersions[0]?.id, "published"],
  ]);
  expect(await versions()).toHaveLength(1);
});

// --- Tiers and revisions (protocol §4) -------------------------------------------------------

async function entitlements(subject: string): Promise<EntitlementsResponse> {
  const { body } = await callJson<EntitlementsResponse>(
    buildPath(ROUTES.entitlements, {}, { subject }),
    { as: APP },
  );
  return body;
}

async function accept(subject: string, policy: string, revision: number): Promise<void> {
  await callJson("/v1/events", {
    as: APP,
    body: {
      events: [
        {
          v: 0,
          type: "accepted",
          subject,
          actor: subject,
          authority: ["terms.accept"],
          document: "terms",
          policy,
          revision,
          occurredAt: new Date(Date.now() - 1000).toISOString(),
          origin: "app",
        },
      ],
    },
  });
}

test("editorial changes pass silently, additive ones are announced, breaking ones ask again", async () => {
  const person = `person:${APP}/u1`;
  const first = await release(APP, await submission(APP, [ACCOUNT], "additive"));
  const terms1 = byDocument(first.policyVersions, "terms")[0];
  expect(terms1?.revision).toBe(1);
  await accept(person, terms1?.id ?? "", 1);
  const notice1 = byDocument(first.policyVersions, "privacy_notice")[0];
  const seen = (policy: string | undefined) =>
    callJson("/v1/events", {
      as: APP,
      body: {
        events: [
          {
            v: 0,
            type: "notice_shown",
            subject: person,
            document: "privacy_notice",
            policy,
            occurredAt: new Date(Date.now() - 500).toISOString(),
            origin: "app",
          },
        ],
      },
    });
  await seen(notice1?.id);
  let decided = await entitlements(person);
  expect(decided.decisions[0]).toMatchObject({ entitled: true });
  expect(decided.prompts).toEqual([]);

  // Editorial: only the text changed. No prompt, no notice, same revision.
  const second = await release(
    APP,
    await submission(
      APP,
      [{ ...ACCOUNT, text: "We run your account. (Typo fixed.)" }],
      "editorial",
    ),
  );
  expect(second.tier.minimum).toBe("editorial");
  expect(
    (await versions({ state: "published", document: "terms" })).map((r) => [r.tier, r.revision]),
  ).toEqual([
    ["additive", 1],
    ["editorial", 1],
  ]);
  decided = await entitlements(person);
  expect(decided.decisions[0]).toMatchObject({ entitled: true });
  expect(decided.prompts).toEqual([]);

  // Additive: a new optional purpose. It starts switched off; the notice is shown again.
  const third = await release(
    APP,
    await submission(
      APP,
      [{ ...ACCOUNT, text: "We run your account. (Typo fixed.)" }, NEWSLETTER],
      "additive",
    ),
  );
  expect(third.tier.minimum).toBe("additive");
  decided = await entitlements(person);
  expect(decided.decisions.find((d) => d.purpose.endsWith("/newsletter"))).toMatchObject({
    entitled: false,
    reason: "purpose_disabled",
  });
  expect(decided.decisions.find((d) => d.purpose.endsWith("/account"))).toMatchObject({
    entitled: true,
  });
  expect(decided.prompts).toEqual([
    expect.objectContaining({ kind: "notice", document: "privacy_notice" }),
  ]);
  // The terms did not change: their version of this change is editorial, and nobody is asked.
  expect((await versions({ state: "published", document: "terms" })).at(-1)).toMatchObject({
    tier: "editorial",
    revision: 1,
  });

  // Breaking: the author declares new terms breaking, although the declarations only changed
  // their text. The document's revision is raised and the terms must be accepted anew.
  const fourth = await release(
    APP,
    await submission(
      APP,
      [{ ...ACCOUNT, text: "We run your account under new terms." }, NEWSLETTER],
      "breaking",
    ),
  );
  expect(fourth.tier).toEqual({ declared: "breaking", minimum: "editorial" });
  const terms4 = (await versions({ state: "published", document: "terms" })).at(-1);
  expect(terms4).toMatchObject({ tier: "breaking", revision: 2 });
  decided = await entitlements(person);
  expect(decided.decisions.find((d) => d.purpose.endsWith("/account"))).toMatchObject({
    entitled: false,
    reason: "terms_outdated",
  });
  expect(decided.prompts).toContainEqual({
    kind: "acceptance",
    document: "terms",
    revision: 2,
    policy: terms4?.id,
  });
  await accept(person, terms4?.id ?? "", 2);
  expect(
    (await entitlements(person)).decisions.find((d) => d.purpose.endsWith("/account")),
  ).toMatchObject({
    entitled: true,
  });
});

test("the versions of one change share the document revision and are published together", async () => {
  await callAdmin("/setup", {
    method: "PUT",
    body: { privacyContact: "privacy@example.org", locales: ["en", "de"] },
  });
  await release(APP, await submission(APP, [ACCOUNT], "additive"));
  const change = await submit(
    APP,
    await submission(APP, [{ ...ACCOUNT, text: "New terms." }], "breaking"),
  );
  const terms = byDocument(change.body.policyVersions, "terms");
  expect(terms).toHaveLength(2);
  // One locale is approved first: nothing is published until the other is.
  await approve([terms[0]?.id ?? ""]);
  expect((await schedule()).published).toEqual([]);
  expect(await store.getPolicyVersion(terms[0]?.id as Hash)).toMatchObject({ state: "approved" });
  await approve(change.body.policyVersions.map((v) => v.id).filter((id) => id !== terms[0]?.id));
  await schedule();
  for (const version of terms) {
    expect(await store.getPolicyVersion(version.id)).toMatchObject({
      state: "published",
      revision: 2,
    });
  }
});

test("a change that is breaking in one locale raises the document revision in all", async () => {
  await callAdmin("/setup", {
    method: "PUT",
    body: { privacyContact: "privacy@example.org", locales: ["en", "de"] },
  });
  const EXTRAS: Declared = {
    name: "extras",
    instrument: "contract",
    text: "Zusatzleistungen.",
    locale: "de",
    optional: true,
  };
  await release(APP, await submission(APP, [ACCOUNT, EXTRAS], "additive"));
  // The section of the purpose that changes exists in German only.
  const change = await release(
    APP,
    await submission(APP, [ACCOUNT, { ...EXTRAS, optional: false, revision: 2 }], "breaking", {
      commit: "5a5a5a5",
    }),
  );
  const terms = byDocument(change.policyVersions, "terms");
  expect(terms).toHaveLength(2);
  for (const version of terms) {
    expect(await store.getPolicyVersion(version.id)).toMatchObject({
      state: "published",
      tier: "breaking",
      revision: 2,
    });
  }
});

test("a breaking change to a purpose without a section of its own raises its document's revision", async () => {
  // The terms' text comes from the account purpose; the second contract purpose has none.
  const SUPPORT: Declared = { name: "support", instrument: "contract", optional: true };
  await release(APP, await submission(APP, [ACCOUNT, SUPPORT], "additive"));
  const change = await release(
    APP,
    await submission(APP, [ACCOUNT, { ...SUPPORT, optional: false, revision: 2 }], "breaking", {
      commit: "6b6b6b6",
    }),
  );
  const [terms] = byDocument(change.policyVersions, "terms");
  expect(await store.getPolicyVersion(terms?.id as Hash)).toMatchObject({
    state: "published",
    tier: "breaking",
    revision: 2,
  });
});

test("new required purposes are enabled on publication; a deployer's setting is never overwritten", async () => {
  await store.setPurposeEnabled(`${APP}/account`, false, new Date().toISOString());
  await release(
    APP,
    await submission(
      APP,
      [
        ACCOUNT,
        NEWSLETTER,
        { name: "invoices", instrument: "legal_obligation", text: "Invoices." },
      ],
      "additive",
    ),
  );
  const { body } = await callAdmin<{ purposes: { purpose: string; enabled: boolean }[] }>(
    `/purposes?app=${APP}`,
  );
  expect(
    Object.fromEntries(body.purposes.map((p) => [p.purpose.split("/")[1], p.enabled])),
  ).toEqual({
    account: false,
    newsletter: false,
    invoices: true,
  });
});

// --- Publication (protocol §5; architecture: publish lock) ----------------------------------

test("concurrent publication runs publish a version once and announce it once", async () => {
  const { body } = await submit(APP, await submission(APP, [NEWSLETTER, ACCOUNT], "additive"));
  await approve(body.policyVersions.map((record) => record.id));
  const reports = await Promise.all(Array.from({ length: 6 }, () => schedule()));
  const published = reports.flatMap((report) => report.published);
  expect(published.toSorted()).toEqual(body.policyVersions.map((record) => record.id).toSorted());
  for (const record of body.policyVersions) {
    await waitForReceived(APP, (r) => r.body?.["policy"] === record.id);
  }
  // Give a duplicate, if there were one, the time to arrive.
  await new Promise((resolve) => setTimeout(resolve, 300));
  // Counted by this test's versions: a webhook of the test before may still be on its way.
  const ids = new Set<unknown>(body.policyVersions.map((record) => record.id));
  const webhooks = (await received(APP)).filter(
    (r) => r.body?.["type"] === "policy.published" && ids.has(r.body["policy"]),
  );
  expect(webhooks).toHaveLength(2);
  expect((await versions({ state: "published" })).map((row) => row.revision)).toEqual([1, 1]);
});

test("an administrator can publish what is due without waiting for the schedule", async () => {
  const { body } = await submit(APP, await submission(APP, [NEWSLETTER], "additive"));
  await approve(body.policyVersions.map((record) => record.id));
  const { status, body: result } = await callAdmin<{ published: string[] }>("/publish", {
    method: "POST",
    email: OTHER_ADMIN,
  });
  expect(status).toBe(200);
  expect(result.published).toEqual(body.policyVersions.map((record) => record.id));
});
