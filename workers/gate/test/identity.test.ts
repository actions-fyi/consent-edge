import { signIdentityAssertion, generateEd25519KeyPair } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { APP } from "./support/fixtures.ts";
import {
  api,
  choose,
  consentsOf,
  core,
  coreState,
  forwardedClaims,
  Jar,
  jsonPage,
  origin,
  originSeenAll,
  setUp,
  signIn,
  until,
  view,
} from "./support/harness.ts";

const IDENTITY = "/.well-known/consentedge/identity";

beforeEach(async () => {
  await setUp();
  await origin({
    pages: {
      "/api/items/1": jsonPage({}, "account"),
      "/api/stats": jsonPage({}, "performance-tracking"),
      "/api/team": jsonPage({}, "team-reports"),
    },
  });
});

async function identityCalls(): Promise<number> {
  return (await originSeenAll()).filter((request) => request.path === IDENTITY).length;
}

test("the app's identity header on a response establishes the party of the next request", async () => {
  const jar = new Jar();
  const signedIn = await signIn(jar, "u1");
  expect(signedIn.headers.get("consentedge-identity")).toBeNull();
  expect(jar.cookies.get("session")).toBe("u1");
  expect(jar.cookies.get("__Host-consentedge-identity")).toMatch(/^ey/);
  expect(
    signedIn.setCookies.find((cookie) => cookie.startsWith("__Host-consentedge-identity=")),
  ).toMatch(/; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure$/);

  await api("/api/items/1", { jar });
  const claims = await forwardedClaims("/api/items/1");
  expect(claims).toMatchObject({ sub: `person:${APP}/u1`, aud: APP, iss: "https://site.test" });
  // The party's state came from core after the sign-in response, and is kept in the party cookie.
  expect(jar.cookies.has("__Host-consentedge-party")).toBe(true);
  // The assertion in the cookie was enough: the app was not asked.
  expect(await identityCalls()).toBe(0);
});

test("without a valid assertion the app's identity path is asked, with the cookies an anonymous party may send", async () => {
  const jar = new Jar();
  jar.cookies.set("session", "u2");
  jar.cookies.set("tracker", "x");
  jar.cookies.set("_perf_id", "1");
  await api("/api/items/1", { jar });
  const asked = (await originSeenAll()).filter((request) => request.path === IDENTITY);
  expect(asked).toHaveLength(1);
  expect(asked[0]?.headers["cookie"]).toBe("session=u2");
  expect(await forwardedClaims("/api/items/1")).toMatchObject({ sub: `person:${APP}/u2` });

  // The answer is kept: the app is not asked again on the next request.
  await api("/api/items/1", { jar });
  expect(await identityCalls()).toBe(1);
});

test("a browser without cookies is nobody, and the app is not asked", async () => {
  await api("/api/items/1");
  expect(await identityCalls()).toBe(0);
  expect(await forwardedClaims("/api/items/1")).toBeUndefined();
});

test('the answer "nobody" is kept too', async () => {
  const jar = new Jar();
  jar.cookies.set("theme", "dark");
  await api("/api/items/1", { jar });
  expect(await identityCalls()).toBe(1);
  expect(jar.cookies.get("__Host-consentedge-identity")).toBe("none");
  await api("/api/items/1", { jar });
  expect(await identityCalls()).toBe(1);
});

test("an assertion the app did not sign is ignored", async () => {
  const stranger = await generateEd25519KeyPair();
  const now = Math.floor(Date.now() / 1000);
  const forged = await signIdentityAssertion(
    {
      iss: APP,
      aud: "https://site.test",
      sub: `person:${APP}/admin`,
      sbj: `person:${APP}/admin`,
      auth: ["consent.manage"],
      exp: now + 120,
    },
    { privateKey: stranger.privateKey, kid: "stranger" },
  );
  const jar = new Jar();
  jar.cookies.set("__Host-consentedge-identity", forged);
  await api("/api/items/1", { jar });
  expect(await forwardedClaims("/api/items/1")).toBeUndefined();
});

test("a signed-in party whose state is not held yet is not asked and gets nothing optional", async () => {
  const jar = new Jar();
  await view("/", { jar: new Jar() });
  // Core does not answer the state while the user signs in.
  await core({ fail: 5 });
  await signIn(jar, "u3");
  const page = await view("/", { jar });
  expect(page.status).toBe(200);
  expect((await api("/api/stats", { jar })).status).toBe(403);
  expect(await forwardedClaims("/")).toMatchObject({
    sub: `person:${APP}/u3`,
    ent: ["account", "consentedge"],
  });
});

test("a signed-in person who has not answered is asked, and the record names the actor", async () => {
  const jar = new Jar();
  await signIn(jar, "u4");
  expect((await view("/", { jar })).status).toBe(302);
  const chosen = await choose(jar, "allow_all");
  expect(chosen.status).toBe(200);
  // A person gets no visitor cookie: the state is the party's.
  expect(jar.cookies.has("__Host-consentedge")).toBe(false);
  const { consents } = await consentsOf(`person:${APP}/u4`);
  expect(consents[0]).toMatchObject({
    subject: `person:${APP}/u4`,
    actor: `person:${APP}/u4`,
    authority: ["consent.manage", "data.request"],
    granted: ["heatmaps", "newsletter", "performance-tracking"],
  });
  expect((await api("/api/stats", { jar })).status).toBe(200);
  expect((await view("/", { jar })).status).toBe(200);
});

test("the state of a person follows them to another browser", async () => {
  const first = new Jar();
  await signIn(first, "u5");
  await choose(first, "allow_all");
  await consentsOf(`person:${APP}/u5`);

  const second = new Jar();
  await signIn(second, "u5");
  expect((await view("/", { jar: second })).status).toBe(200);
  expect((await api("/api/stats", { jar: second })).status).toBe(200);
});

test("an authorised representative consents for the organisation; a member is never asked", async () => {
  const member = new Jar();
  await signIn(member, "org.acme.m1.member");
  // A member who may not consent is checked against the organisation's consent and not asked.
  expect((await view("/", { jar: member })).status).toBe(200);
  expect((await api("/api/team", { jar: member })).status).toBe(403);
  const refused = await view("/.well-known/consentedge/consent", { jar: member });
  expect(refused.status).toBe(302);

  const representative = new Jar();
  await signIn(representative, "org.acme.r1.rep");
  expect((await view("/", { jar: representative })).status).toBe(302);
  await choose(representative, "allow_all");
  const { consents } = await consentsOf(`org:${APP}/acme`);
  // An organisation consents only to what is its own: never to a person's data.
  expect(consents[0]).toMatchObject({
    subject: `org:${APP}/acme`,
    actor: `person:${APP}/r1`,
    authority: ["consent.manage"],
    granted: ["team-reports"],
  });
  expect(Object.keys(consents[0]?.offered ?? {})).toEqual(["team-reports"]);
  expect((await api("/api/team", { jar: representative })).status).toBe(200);

  // Another member signs in and is covered by the organisation's consent.
  const other = new Jar();
  await signIn(other, "org.acme.m2.member");
  expect((await api("/api/team", { jar: other })).status).toBe(200);
  expect(await forwardedClaims("/api/team")).toMatchObject({ sub: `org:${APP}/acme` });
});

test("signing out removes the party's state from the browser", async () => {
  const jar = new Jar();
  await signIn(jar, "u6");
  await api("/api/items/1", { jar });
  expect(jar.cookies.has("__Host-consentedge-party")).toBe(true);
  await api("/logout", { jar });
  expect(jar.cookies.get("__Host-consentedge-identity")).toBe("none");
  expect(jar.cookies.has("__Host-consentedge-party")).toBe(false);
  await api("/api/items/1", { jar });
  expect(await forwardedClaims("/api/items/1")).toBeUndefined();
});

test("a site without the SDK asks the app nothing", async () => {
  const jar = new Jar();
  jar.cookies.set("session", "u7");
  const answer = await api("/api/items/1", { jar, vars: { POLICY_SOURCE: "authored" } });
  expect(answer.status).toBe(200);
  const seen = await originSeenAll();
  expect(seen.map((request) => request.path)).toEqual(["/api/items/1"]);
  await until(async () => (await coreState()).requests.length > 0, "the policy request");
  expect((await coreState()).observed).toEqual([]);
});

test("a choice made in one browser counts in the party's other browser at once", async () => {
  // The same person is signed in in two browsers. The second holds a fresh party cookie.
  const first = new Jar();
  const second = new Jar();
  await signIn(second, "u6");
  await until(async () => {
    await api("/api/items/1", { jar: second });
    return second.cookies.has("__Host-consentedge-party");
  }, "the party cookie of the second browser");
  expect((await api("/api/stats", { jar: second })).status).toBe(403);

  await signIn(first, "u6");
  expect((await choose(first, "allow_all")).status).toBe(200);

  // The middleware kept what it recorded. The cookie of the second browser is older: it loses.
  expect((await api("/api/stats", { jar: second })).status).toBe(200);
});

test("an assertion made for another site is not accepted", async () => {
  // The same app slug and keys behind another hostname: staging and production, for example.
  await origin({ audience: "https://staging.site.test" });
  const jar = new Jar();
  await signIn(jar, "aud1");
  await api("/api/items/1", { jar });
  expect(await forwardedClaims("/api/items/1")).toBeUndefined();
  // The same session is accepted once the assertion names this site.
  await origin({ audience: "https://site.test" });
  jar.cookies.delete("__Host-consentedge-identity");
  await api("/api/items/1", { jar });
  expect(await forwardedClaims("/api/items/1")).toMatchObject({ sub: `person:${APP}/aud1` });
});
