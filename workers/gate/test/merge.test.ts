import { verifyConsentProof, type EventRecord, type PolicyVersion } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { APP, PRIVACY_MD, VARIABLES } from "./support/fixtures.ts";
import {
  api,
  buttonText,
  call,
  choose,
  clickCapture,
  consentsOf,
  core,
  coreState,
  forwardedClaims,
  html,
  Jar,
  jsonPage,
  origin,
  pageData,
  setUp,
  signIn,
  until,
  view,
  visitorOf,
} from "./support/harness.ts";

const MERGE = "/.well-known/consentedge/merge";

let version: PolicyVersion;

beforeEach(async () => {
  await setUp();
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
  const set = await core({ reset: true, policy: { content: PRIVACY_MD, variables: VARIABLES } });
  if (!set.version) throw new Error("no policy");
  version = set.version;
});

/** Records of an account at core, as an earlier session of the person would have left them. */
function accountRecords(account: string, at: string): EventRecord[] {
  const offered = Object.fromEntries(
    version.declarations
      .filter((declaration) => declaration.optional && declaration.owner === "person")
      .filter((declaration) => declaration.jurisdiction.length === 0)
      .map((declaration) => [
        declaration.id,
        { revision: declaration.revision, block: declaration.block },
      ]),
  );
  const common = {
    v: 0 as const,
    app: APP,
    subject: account,
    actor: account,
    authority: ["consent.manage" as const],
    origin: "core" as const,
  };
  return [
    {
      ...common,
      type: "consent",
      occurredAt: at,
      version: version.number,
      policy: version.root,
      offered,
      granted: ["newsletter"],
      presented: Object.keys(offered).toSorted(),
      proof: version.root,
    },
    {
      ...common,
      type: "withdrawn",
      occurredAt: at.replace("T10", "T11"),
      declarations: ["newsletter"],
    },
  ] as EventRecord[];
}

function mergedAt(account: string) {
  return until(async () => {
    const events = (await coreState()).events.filter(
      (event) => event.type === "merged" && event.subject === account,
    );
    return events.length > 0 && events;
  }, "the merge record");
}

test("a visitor who signs in is merged into the account without a prompt", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  const visitor = visitorOf(jar);
  await consentsOf(visitor);

  await signIn(jar, "m1");
  // The request that carries both identities asks core, after the response.
  await api("/api/stats", { jar });
  const account = `person:${APP}/m1`;
  const [merged] = await mergedAt(account);
  expect(merged).toMatchObject({ type: "merged", from: visitor, actor: account, origin: "core" });
  expect(Object.keys((merged as { carried: object }).carried).toSorted()).toEqual([
    "heatmaps",
    "newsletter",
    "performance-tracking",
  ]);

  // The next request acts on core's answer: the visitor cookie goes, the account's state comes.
  const next = await view("/", { jar });
  expect(next.status).toBe(200);
  expect(jar.cookies.has("__Host-consentedge")).toBe(false);
  expect(jar.cookies.has("__Host-consentedge-party")).toBe(true);
  expect((await api("/api/stats", { jar })).status).toBe(200);
  expect(await forwardedClaims("/api/stats")).toMatchObject({
    sub: account,
    ent: ["account", "consentedge", "heatmaps", "newsletter", "performance-tracking"],
  });
  // Nothing was recorded for the visitor, and core was asked once.
  expect((await coreState()).merges).toHaveLength(1);
});

test("the merge carries the version the visitor answered: what it declined is not asked again", async () => {
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  const visitor = visitorOf(jar);
  await consentsOf(visitor);

  // The account has no record of its own: it never answered anything.
  await signIn(jar, "m4");
  await api("/api/stats", { jar });
  const account = `person:${APP}/m4`;
  const [merged] = await mergedAt(account);
  // The record carries the grant, and the fact that the visitor answered this version.
  expect(merged).toMatchObject({
    type: "merged",
    from: visitor,
    answered: {
      version: version.number,
      policy: version.root,
      presented: ["heatmaps", "newsletter", "performance-tracking"],
      declined: ["heatmaps", "performance-tracking"],
    },
  });
  expect(Object.keys((merged as { carried: object }).carried)).toEqual(["newsletter"]);

  // The account now counts as having answered: no consent page, on any page of the site.
  const next = await until(async () => {
    const answer = await view("/", { jar });
    return jar.cookies.has("__Host-consentedge-party") && answer;
  }, "the account's state");
  expect(next.status).toBe(200);
  await origin({ pages: { "/stats": html("<h1>Statistics</h1>", "") } });
  expect((await view("/stats", { jar })).status).toBe(200);
  // What the visitor declined stays declined.
  expect((await api("/api/stats", { jar })).status).toBe(403);
  expect(await forwardedClaims("/stats")).toMatchObject({
    sub: account,
    ent: ["account", "consentedge", "newsletter"],
    st: {
      answered: { version: version.number },
      presented: ["heatmaps", "newsletter", "performance-tracking"],
    },
  });
  // In another browser of the same person the answer counts too.
  const other = new Jar();
  await signIn(other, "m4");
  await until(async () => (await view("/", { jar: other })).status === 200, "the other browser");
});

test("a grant against a standing withdrawal is a conflict: the user is asked, and the answer supersedes both", async () => {
  const account = `person:${APP}/m2`;
  await core({ events: accountRecords(account, "2026-11-01T10:00:00.000Z") });
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  const visitor = visitorOf(jar);
  await consentsOf(visitor);
  await signIn(jar, "m2");
  await api("/api/stats", { jar });
  await until(async () => (await coreState()).merges.length > 0, "the merge request");

  // Core answered with a conflict: the next page view shows the merge prompt.
  const page = await until(async () => {
    const answer = await view("/account?tab=1", { jar });
    return answer.status === 302 && answer;
  }, "the merge prompt");
  expect(page.headers.get("location")).toBe(`${MERGE}?return=%2Faccount%3Ftab%3D1`);
  // Nothing was recorded yet.
  expect((await coreState()).events.filter((event) => event.type === "merged")).toEqual([]);
  // An API request is not interrupted.
  expect((await api("/api/stats", { jar })).status).toBe(403);

  const prompt = await view(page.headers.get("location") ?? "", { jar });
  expect(prompt.status).toBe(200);
  expect(prompt.text).toContain("Confirm your choices");
  expect(prompt.text).toContain("On this device");
  expect(prompt.text).toContain("We send you our newsletter.");
  const boxes = [...prompt.text.matchAll(/<input type="checkbox"[^>]*>/g)].map((match) => match[0]);
  expect(boxes).toHaveLength(1);
  expect(boxes[0]).toContain('value="newsletter"');
  expect(boxes[0]).not.toMatch(/\bchecked\b/);
  const data = pageData(prompt);
  expect(data).toMatchObject({ post: MERGE, policy: false, return: "/account?tab=1" });
  expect(data.echo.offered).toEqual(["newsletter"]);

  const answered = await call(MERGE, {
    jar,
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({
      ...data.echo,
      button: "confirm",
      selected: ["newsletter"],
      return: data.return,
      capture: clickCapture("confirm", buttonText(prompt, "confirm"), false),
    }),
  });
  expect(answered.status).toBe(200);
  expect(answered.json<{ redirect: string }>().redirect).toBe("/account?tab=1");
  expect(jar.cookies.has("__Host-consentedge")).toBe(false);
  expect(jar.cookies.has("__Host-consentedge-party")).toBe(true);

  // Core records both: the merge, and the consent that supersedes both sides, with its own proof.
  const [merged] = await mergedAt(account);
  expect(merged).toMatchObject({ from: visitor, carried: {} });
  const { state, consents } = await consentsOf(account, 2);
  const superseding = consents.find((event) => event.origin === "gate");
  expect(superseding).toMatchObject({
    subject: account,
    actor: account,
    granted: ["newsletter"],
    version: 1,
  });
  expect(Object.keys(superseding?.offered ?? {})).toEqual(["newsletter"]);
  const sent = state.proofs[superseding?.id ?? ""];
  expect(sent?.proof).toMatchObject({
    surface: "merge_prompt",
    policyEnd: null,
    endReached: false,
    button: { id: "confirm", text: "Confirm" },
  });
  expect(superseding && sent && (await verifyConsentProof(superseding, sent.proof))).toMatchObject({
    ok: true,
  });

  // The prompt is not shown again, and the answer applies at once.
  expect((await view("/account?tab=1", { jar })).status).not.toBe(302);
  expect(await forwardedClaims("/account?tab=1")).toMatchObject({
    sub: account,
    ent: ["account", "consentedge", "newsletter"],
  });
});

test("an unticked box in the merge prompt is a refusal", async () => {
  const account = `person:${APP}/m3`;
  await core({ events: accountRecords(account, "2026-11-02T10:00:00.000Z") });
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  await consentsOf(visitorOf(jar));
  await signIn(jar, "m3");
  await api("/api/stats", { jar });
  const prompt = await until(async () => {
    const answer = await view(MERGE, { jar });
    return answer.status === 200 && answer;
  }, "the merge prompt");
  const data = pageData(prompt);
  const body = {
    ...data.echo,
    button: "confirm",
    selected: [],
    capture: clickCapture("confirm", "Confirm", false),
  };
  const post = (headers: Record<string, string>, change: object = {}) =>
    call(MERGE, {
      jar,
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ ...body, ...change }),
    });
  // Only from a page of this site, and only for the conflicts that were shown.
  expect((await post({ "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await post({ "sec-fetch-site": "same-origin" }, { offered: ["heatmaps"] })).status).toBe(
    409,
  );
  expect((await post({ "sec-fetch-site": "same-origin" })).status).toBe(200);
  const { consents } = await consentsOf(account, 2);
  expect(consents.find((event) => event.origin === "gate")).toMatchObject({ granted: [] });
});

test("without a merge to confirm the merge path sends the browser back", async () => {
  const answer = await view(`${MERGE}?return=%2Fx`);
  expect(answer.status).toBe(302);
  expect(answer.headers.get("location")).toBe("/x");
});
