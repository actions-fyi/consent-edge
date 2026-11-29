/**
 * What the SDK and the user dashboard need from core beyond the first protocol draft: the list of
 * versions in force, objections, acceptance for an organisation, and that a change made in the
 * admin dashboard supersedes what was pending.
 */
import {
  buildPath,
  PublishedPolicyVersionsResponseSchema,
  RequestStatusReportResponseSchema,
  ROUTES,
} from "@consentedge/schema";
import type {
  EntitlementsResponse,
  ManifestSubmitResponse,
  Problem,
  PublishedPolicyVersionsResponse,
  StoredEvent,
} from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import type { PolicyVersionRow } from "../src/store/index.ts";
import type { ChoicesView } from "../src/user/choices.ts";
import {
  appToken,
  callAdmin,
  callJson,
  callUser,
  ciToken,
  clearRecords,
  registerApp,
  testStore,
  userSession,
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

const APP = "app-a";
const PERSON = `person:${APP}/u1`;
const ORG = `org:${APP}/acme`;
const ALL = ["consent.manage", "terms.accept", "data.request", "privacy.manage"] as const;
const U1: Identity = { app: APP, user: "u1", authority: [...ALL] };
/** u1 signed in as themselves, within the organisation. */
const MEMBER: Identity = { ...U1, org: ORG };

const DECLARED: Declared[] = [
  { name: "account", instrument: "contract", text: "We run your account." },
  { name: "newsletter", instrument: "consent", text: "We send news." },
  { name: "stats", instrument: "legitimate_interest", optional: true, text: "We count visits." },
  {
    name: "hosting",
    instrument: "processor_agreement",
    owner: "organisation",
    text: "We process on your behalf.",
  },
];

type Refusal = Problem & Record<string, unknown>;

let released: ManifestSubmitResponse;

function versionOf(document: string) {
  const found = released.policyVersions.find((record) => record.version.document === document);
  if (!found) throw new Error(`No version of ${document}`);
  return found;
}

beforeEach(async () => {
  await clearRecords();
  await registerFullApp(APP);
  await setUp();
  released = await release(APP, await submission(APP, DECLARED, "additive"));
  await callAdmin("/purposes", { method: "PUT", body: { purpose: `${APP}/stats`, enabled: true } });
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

test("the versions in force are listed for the app, as the webhooks announced them", async () => {
  const path = buildPath(ROUTES.policyVersions, { app: APP });
  const first = await callJson<PublishedPolicyVersionsResponse>(path, { as: APP });
  expect(first.status).toBe(200);
  expect(v.is(PublishedPolicyVersionsResponseSchema, first.body)).toBe(true);
  expect(first.body.policyVersions.map((version) => version.document).toSorted()).toEqual([
    "privacy_notice",
    "processing_agreement",
    "terms",
  ]);
  const terms = versionOf("terms");
  expect(first.body.policyVersions).toContainEqual({
    policy: terms.id,
    document: "terms",
    locale: terms.version.locale,
    region: terms.version.region,
    revision: 1,
    manifest: released.manifest,
    effectiveAt: terms.version.effectiveAt,
    // What an app needs to tell a notice that must be shown again from one that need not.
    tier: "additive",
    noticeFrom: terms.version.effectiveAt,
  });

  // A breaking change replaces the terms in force and raises the revision; a pending one is not
  // listed.
  const changed = structuredClone(DECLARED);
  changed[0] = { ...DECLARED[0]!, text: "New terms." };
  const second = await release(APP, await submission(APP, changed, "breaking"));
  changed[0] = { ...DECLARED[0]!, text: "Newer terms, still pending." };
  await submit(APP, await submission(APP, changed, "breaking"));
  const after = await callJson<PublishedPolicyVersionsResponse>(path, { as: APP });
  const newTerms = second.policyVersions.find((record) => record.version.document === "terms");
  expect(after.body.policyVersions.filter((version) => version.document === "terms")).toEqual([
    expect.objectContaining({ policy: newTerms?.id, revision: 2, manifest: second.manifest }),
  ]);

  // CI of the app may read it too, also from a pull request's ref, which may not submit;
  // another repository, another app and an anonymous caller may not.
  expect((await callJson(path, { token: await ciToken() })).status).toBe(200);
  const pullRequest = await ciToken({ ref: "refs/pull/7/merge" });
  expect((await callJson(path, { token: pullRequest })).status).toBe(200);
  expect(
    (await callJson(buildPath(ROUTES.manifestCurrent, { app: APP }), { token: pullRequest }))
      .status,
  ).toBe(200);
  expect((await submit(APP, await submission(APP, DECLARED, "additive"), pullRequest)).status).toBe(
    403,
  );
  expect(
    (await callJson(path, { token: await ciToken({ repository: "mallory/app" }) })).status,
  ).toBe(403);
  await registerApp("app-b");
  expect((await callJson(path, { as: "app-b" })).status).toBe(403);
  expect((await callJson(path, {})).status).toBe(401);
  // An app without publications gets an empty list, not an error.
  const empty = await callJson<PublishedPolicyVersionsResponse>(
    buildPath(ROUTES.policyVersions, { app: "app-b" }),
    { as: "app-b" },
  );
  expect(empty.body).toEqual({ policyVersions: [] });
});

test("an app reports a request's status on the route of the protocol", async () => {
  const session = await userSession(U1);
  const filed = await callUser<{ request: { id: string; deadline: string } }>(
    "/requests",
    session,
    { body: { kind: "export" } },
  );
  const { id } = filed.body.request;
  const reported = await callJson(buildPath(ROUTES.requestStatus, { id }), {
    token: await appToken(APP),
    body: { id: "job-1", kind: "export", status: "completed" },
  });
  expect(reported.status).toBe(200);
  expect(v.is(RequestStatusReportResponseSchema, reported.body)).toBe(true);
  expect(reported.body).toMatchObject({
    id,
    status: "completed",
    deadline: filed.body.request.deadline,
  });
  // The ID under which the app tracks the request is kept, so core can ask for the download.
  await expect((await testStore()).getRequest(id)).resolves.toMatchObject({
    status: "completed",
    appRequestId: "job-1",
  });
});

test("an objection ends a purpose that runs on a legitimate interest", async () => {
  const session = await userSession(U1);
  const stats = `${APP}/stats`;
  const before = (await callUser<ChoicesView>("/choices", session)).body.purposes;
  expect(before.find((choice) => choice.purpose === stats)).toMatchObject({
    entitled: true,
    canObject: true,
    objectionRefusal: null,
  });
  expect(before.find((choice) => choice.purpose === `${APP}/newsletter`)).toMatchObject({
    canObject: false,
    objectionRefusal: "not_objectable",
  });

  const objected = await callUser<{ event: string }>("/objections", session, {
    body: { purpose: stats, policy: versionOf("privacy_notice").id },
  });
  expect(objected.status).toBe(201);
  expect(await eventsOf(PERSON)).toEqual([
    expect.objectContaining({
      id: objected.body.event,
      type: "objected",
      purpose: stats,
      revision: 1,
      actor: PERSON,
      authority: [...ALL],
      origin: "core",
    }),
  ]);
  expect((await entitlements(PERSON)).decisions.find((d) => d.purpose === stats)).toMatchObject({
    entitled: false,
    reason: "objected",
  });
  const after = (await callUser<ChoicesView>("/choices", session)).body.purposes;
  expect(after.find((choice) => choice.purpose === stats)).toMatchObject({
    entitled: false,
    grant: { state: "objected" },
    canObject: false,
    objectionRefusal: "already_objected",
  });

  // Not to a consent or contract purpose, not without the authority, not for someone else, not
  // to a purpose that does not exist.
  const refused = async (identity: Identity, purpose: string) => {
    const response = await callUser<Refusal>("/objections", await userSession(identity), {
      body: { purpose },
    });
    return [response.status, response.body["code"]];
  };
  expect(await refused(U1, `${APP}/newsletter`)).toEqual([403, "not_objectable"]);
  expect(await refused(U1, `${APP}/account`)).toEqual([403, "not_objectable"]);
  expect(await refused({ ...U1, authority: ["consent.manage"] }, stats)).toEqual([
    403,
    "missing_authority",
  ]);
  expect(await refused({ ...U1, subject: `person:${APP}/u2` }, stats)).toEqual([
    403,
    "not_the_data_subject",
  ]);
  expect(await refused(U1, `${APP}/nothing`)).toEqual([404, undefined]);
});

test("a person with the authority accepts a document for their organisation", async () => {
  const session = await userSession(MEMBER);
  const agreement = versionOf("processing_agreement");
  type Documents = {
    documents: {
      document: string;
      acceptance: string;
      organisation: { subject: string; acceptance: string; acceptedRevision: number | null } | null;
    }[];
  };
  const listed = async () =>
    (await callUser<Documents>("/documents", session)).body.documents.find(
      (document) => document.document === "processing_agreement",
    );
  expect(await listed()).toMatchObject({
    acceptance: "none",
    organisation: { subject: ORG, acceptance: "none", acceptedRevision: null },
  });
  expect(
    (await entitlements(PERSON, ORG)).decisions.find((d) => d.purpose.endsWith("/hosting")),
  ).toMatchObject({ entitled: false, reason: "organisation_not_accepted" });

  const accepted = await callUser<{ subject: string }>("/acceptances", session, {
    body: { policy: agreement.id, subject: ORG },
  });
  expect(accepted.status).toBe(201);
  expect(accepted.body.subject).toBe(ORG);
  // The organisation is the subject, the person the actor.
  expect(await eventsOf(ORG)).toEqual([
    expect.objectContaining({
      type: "accepted",
      subject: ORG,
      actor: PERSON,
      document: "processing_agreement",
      policy: agreement.id,
      revision: 1,
      origin: "core",
    }),
  ]);
  expect(await eventsOf(PERSON)).toEqual([]);
  expect(await listed()).toMatchObject({
    acceptance: "none",
    organisation: { subject: ORG, acceptance: "accepted", acceptedRevision: 1 },
  });
  expect(
    (await entitlements(PERSON, ORG)).decisions.find((d) => d.purpose.endsWith("/hosting")),
  ).toMatchObject({ entitled: true });

  // Without an organisation the list has none.
  const alone = await callUser<Documents>("/documents", await userSession(U1));
  expect(alone.body.documents.every((document) => document.organisation === null)).toBe(true);

  const refused = async (identity: Identity, subject: string) => {
    const response = await callUser<Refusal>("/acceptances", await userSession(identity), {
      body: { policy: agreement.id, subject },
    });
    return [response.status, response.body["code"]];
  };
  // Only for the organisation the token names, only with the authority, and no other person.
  expect(await refused(MEMBER, `org:${APP}/other`)).toEqual([403, "not_the_organisation"]);
  expect(await refused(U1, ORG)).toEqual([403, "not_the_organisation"]);
  expect(await refused({ ...MEMBER, authority: ["consent.manage"] }, ORG)).toEqual([
    403,
    "missing_authority",
  ]);
  expect(await refused(MEMBER, `person:${APP}/u2`)).toEqual([403, "not_the_organisation"]);
});

test("versions assembled in the admin dashboard supersede the ones still pending", async () => {
  const assemble = async () => {
    const response = await callAdmin<{ policyVersions: PolicyVersionRow[] }>(
      `/apps/${APP}/policy-versions`,
      { method: "POST", body: { tier: "editorial" } },
    );
    expect(response.status).toBe(201);
    return response.body.policyVersions;
  };
  const first = await assemble();
  expect(first.length).toBeGreaterThan(0);
  // Time moves on, so the second assembly yields other versions (another effective date).
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await assemble();
  const store = await testStore();
  for (const row of first) {
    expect(await store.getPolicyVersion(row.id)).toMatchObject({
      state: "rejected",
      rejectedBy: "superseded",
    });
  }
  const pending = await store.listPolicyVersions(APP, { state: "pending" });
  expect(pending.map((row) => row.id).toSorted()).toEqual(second.map((row) => row.id).toSorted());
  // A submission from CI does the same to what the dashboard left pending.
  const changed = structuredClone(DECLARED);
  changed[1] = { ...DECLARED[1]!, text: "We send news, monthly." };
  const submitted = await submit(APP, await submission(APP, changed, "editorial"));
  expect(submitted.status).toBe(201);
  expect(
    (await store.listPolicyVersions(APP, { state: "pending" })).map((row) => row.id).toSorted(),
  ).toEqual(submitted.body.policyVersions.map((row) => row.id).toSorted());
});
