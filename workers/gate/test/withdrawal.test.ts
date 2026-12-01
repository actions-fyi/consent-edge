import { problemCode, toTimestamp, type Problem } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { APP } from "./support/fixtures.ts";
import {
  api,
  call,
  choose,
  consentsOf,
  coreState,
  forwardedClaims,
  grantedState,
  html,
  Jar,
  jarWith,
  jsonPage,
  origin,
  setUp,
  signIn,
  until,
  view,
  visitorOf,
} from "./support/harness.ts";

const POLICY = "/.well-known/consentedge/policy";

beforeEach(async () => {
  await setUp();
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
});

function post(jar: Jar, form: Record<string, string>, headers: Record<string, string> = {}) {
  return call(POLICY, {
    jar,
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body: new URLSearchParams(form).toString(),
  });
}

function eventsOf(subject: string | undefined, type: string) {
  return until(async () => {
    const events = (await coreState()).events.filter(
      (event) => event.type === type && event.subject === subject,
    );
    return events.length > 0 && events;
  }, `${type} at core`);
}

test("a withdrawal takes effect at once and expires the cookies it covers", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  const visitor = visitorOf(jar);
  jar.cookies.set("_perf_id", "1");
  jar.cookies.set("nl_seen", "1");
  jar.cookies.set("theme", "dark");
  expect((await api("/api/stats", { jar })).status).toBe(200);

  const withdrawn = await post(jar, { action: "withdraw", declaration: "performance-tracking" });
  expect(withdrawn.status).toBe(303);
  // The page that follows tells the visitor what is left for them to do (see below).
  expect(withdrawn.headers.get("location")).toBe(`${POLICY}?withdrawn=performance-tracking`);
  // The cookie of the withdrawn declaration is expired; the others stay.
  expect(withdrawn.setCookies).toContain("_perf_id=; Path=/; Max-Age=0");
  // It is expired for the parent domain too: the middleware does not know how it was set.
  expect(withdrawn.setCookies).toContain("_perf_id=; Path=/; Domain=site.test; Max-Age=0");
  expect(jar.cookies.has("_perf_id")).toBe(false);
  expect(jar.cookies.has("nl_seen")).toBe(true);
  expect(jar.cookies.has("theme")).toBe(true);

  // The very next request is decided with the withdrawal.
  expect((await api("/api/stats", { jar })).status).toBe(403);
  expect(visitorOf(jar)).toBe(visitor);

  const [event] = await eventsOf(visitor, "withdrawn");
  expect(event).toMatchObject({
    type: "withdrawn",
    origin: "gate",
    declarations: ["performance-tracking"],
    context: { region: "DE", gpc: false },
  });
  expect(event && "actor" in event).toBe(false);
});

test("after a withdrawal the page script is told what to remove, and stray cookies keep being expired", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  await post(jar, { action: "withdraw", declaration: "performance-tracking" });
  await origin({ pages: { "/": html("<h1>Home</h1>", "") } });
  // A cookie that comes back, for instance from another tab.
  jar.cookies.set("_perf_id", "2");
  const page = await view("/", { jar });
  expect(page.status).toBe(200);
  expect(page.setCookies).toContain("_perf_id=; Path=/; Max-Age=0");
  const config = /data-consentedge="([^"]+)"/.exec(page.text)?.[1] ?? "";
  const parsed = JSON.parse(config.replaceAll("&quot;", '"')) as { a: string[][]; x: string[][] };
  // The patterns of what is not entitled: the withdrawn declaration and what depends on it.
  expect(parsed.x[0]).toEqual(expect.arrayContaining(["_perf_*", "_heat"]));
  expect(parsed.x[0]).not.toContain("nl_*");
  expect(parsed.x[1]).toEqual(["perf.*", "portal.*"]);
  expect(parsed.a[0]).not.toContain("_perf_*");
  // What depends on the withdrawn declaration is not entitled either.
  expect(await forwardedClaims("/")).toMatchObject({
    ent: ["account", "consentedge", "newsletter"],
  });
  // A withdrawal is not a reason to ask again.
  expect((await view("/", { jar })).status).toBe(200);
});

test("only what stands can be withdrawn, and only from the site's own page", async () => {
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  const visitor = visitorOf(jar);
  const cross = await post(
    jar,
    { action: "withdraw", declaration: "newsletter" },
    { "sec-fetch-site": "cross-site" },
  );
  expect(cross.status).toBe(403);
  for (const declaration of ["performance-tracking", "account", "nope"]) {
    const answer = await post(jar, { action: "withdraw", declaration });
    expect(answer.status).toBe(303);
    expect(answer.setCookies).toEqual([]);
  }
  expect((await post(jar, { action: "dance" })).status).toBe(400);
  // Nobody: nothing to withdraw.
  expect(
    (await post(new Jar(), { action: "withdraw", declaration: "newsletter" })).setCookies,
  ).toEqual([]);
  await post(jar, { action: "withdraw", declaration: "newsletter" });
  await eventsOf(visitor, "withdrawn");
  const withdrawals = (await coreState()).events.filter((event) => event.type === "withdrawn");
  expect(withdrawals).toHaveLength(1);
});

test("a signed-in person withdraws as themselves", async () => {
  const jar = new Jar();
  await signIn(jar, "w1");
  await choose(jar, "allow_all");
  const account = `person:${APP}/w1`;
  await consentsOf(account);
  await post(jar, { action: "withdraw", declaration: "newsletter" });
  const [event] = await eventsOf(account, "withdrawn");
  expect(event).toMatchObject({
    actor: account,
    authority: ["consent.manage", "data.request"],
    declarations: ["newsletter"],
  });
  expect((await api("/api/stats", { jar })).status).toBe(200);
  expect(await forwardedClaims("/api/stats")).toMatchObject({
    ent: ["account", "consentedge", "heatmaps", "performance-tracking"],
  });
});

test("a member who may not consent cannot withdraw for the organisation", async () => {
  const representative = new Jar();
  await signIn(representative, "org.wco.r1.rep");
  await choose(representative, "allow_all");
  await consentsOf(`org:${APP}/wco`);
  const member = new Jar();
  await signIn(member, "org.wco.m1.member");
  await api("/api/stats", { jar: member });
  const answer = await post(member, { action: "withdraw", declaration: "team-reports" });
  expect(answer.status).toBe(403);
  expect(problemCode(answer.json<Problem>())).toBe("forbidden");
});

test("an erasure request removes everything, all cookies included", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  const visitor = visitorOf(jar);
  jar.cookies.set("_perf_id", "1");
  jar.cookies.set("theme", "dark");
  jar.cookies.set("tracker", "t");

  const erased = await post(jar, { action: "erase" });
  expect(erased.status).toBe(303);
  expect(erased.headers.get("location")).toBe(`${POLICY}?erased=1`);
  expect(erased.headers.get("clear-site-data")).toBe('"cookies", "storage"');
  expect(erased.setCookies).toEqual(
    expect.arrayContaining([
      "__Host-consentedge=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure",
      "__Host-consentedge-party=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure",
      "__Host-consentedge-identity=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure",
      "_perf_id=; Path=/; Max-Age=0",
      "theme=; Path=/; Max-Age=0",
      "tracker=; Path=/; Max-Age=0",
    ]),
  );
  expect([...jar.cookies.keys()]).toEqual([]);

  const [event] = await eventsOf(visitor, "request_erasure");
  expect(event).toMatchObject({ type: "request_erasure", origin: "gate" });
  const request = event as { request: string; deadline: string; occurredAt: string };
  expect(request.request).toMatch(/^req_[0-9a-f]{24}$/);
  const days = (Date.parse(request.deadline) - Date.parse(request.occurredAt)) / 86_400_000;
  expect(days).toBe(30);

  // The page after it says so, and the visitor is new.
  const after = await view(`${POLICY}?erased=1`, { jar });
  expect(after.text).toContain("Your request was recorded.");
  expect((await view("/", { jar })).status).toBe(302);
});

test("a person needs the authority to request erasure; nobody has nothing to erase", async () => {
  const representative = new Jar();
  await signIn(representative, "org.eco.r1.rep");
  await api("/api/stats", { jar: representative });
  const refused = await post(representative, { action: "erase" });
  expect(refused.status).toBe(403);
  expect(refused.json<{ code: string }>().code).toBe("missing_authority");

  const person = new Jar();
  await signIn(person, "e1");
  await api("/api/stats", { jar: person });
  expect((await post(person, { action: "erase" })).status).toBe(303);
  const [event] = await eventsOf(`person:${APP}/e1`, "request_erasure");
  expect(event).toMatchObject({ actor: `person:${APP}/e1` });

  const nobody = await post(new Jar(), { action: "erase" });
  expect(nobody.headers.get("clear-site-data")).toBeNull();
});

test("a withdrawal also expires the cookies of what depends on the withdrawn declaration", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  jar.cookies.set("_heat", "1");
  jar.cookies.set("nl_seen", "1");
  const withdrawn = await post(jar, { action: "withdraw", declaration: "performance-tracking" });
  // `heatmaps` depends on `performance-tracking`: its cookie goes on the same response.
  expect(withdrawn.setCookies).toContain("_heat=; Path=/; Max-Age=0");
  expect(jar.cookies.has("_heat")).toBe(false);
  expect(jar.cookies.has("nl_seen")).toBe(true);
});

test("a decline after a grant expires the cookies like a withdrawal", async () => {
  // The visitor allowed everything 300 days ago. The consent is due again (twelve months less
  // 90 days), so the consent page offers it once more.
  const DAYS_AGO = 300;
  const given = toTimestamp(Date.now() - DAYS_AGO * 24 * 60 * 60 * 1000);
  const jar = await jarWith(
    grantedState("device:declines-later", given, {
      "performance-tracking": 2,
      heatmaps: 1,
      newsletter: 1,
    }),
  );
  jar.cookies.set("_perf_id", "1");
  jar.cookies.set("nl_seen", "1");
  expect((await api("/api/stats", { jar })).status).toBe(200);
  // Choosing again on the consent page and allowing less is a decline, not a `withdrawn` state.
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  expect((await api("/api/stats", { jar })).status).toBe(403);
  await origin({ pages: { "/": html("<h1>Home</h1>", "") } });
  const page = await view("/", { jar });
  expect(page.status).toBe(200);
  expect(page.setCookies).toContain("_perf_id=; Path=/; Max-Age=0");
  expect(jar.cookies.has("_perf_id")).toBe(false);
  expect(jar.cookies.has("nl_seen")).toBe(true);
  const config = /data-consentedge="([^"]+)"/.exec(page.text)?.[1] ?? "";
  const parsed = JSON.parse(config.replaceAll("&quot;", '"')) as { x: string[][] };
  expect(parsed.x[0]).toContain("_perf_*");
  expect(parsed.x[1]).toContain("perf.*");
});

test("after a withdrawal the policy page says what is left for the user to do", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  const withdrawn = await post(jar, { action: "withdraw", declaration: "performance-tracking" });
  const page = await view(withdrawn.headers.get("location") ?? "", { jar });
  expect(page.status).toBe(200);
  // The rule of the method `user` of the withdrawn declaration: its text and its link.
  expect(page.text).toContain("What is left for you to do");
  expect(page.text).toContain(
    'data-guidance="performance-tracking" data-target="*.analytics.example"',
  );
  expect(page.text).toContain("Sign in at the analytics provider and delete your profile.");
  expect(page.text).toContain('href="https://privacy.analytics.example/delete"');
  // A step for the privacy contact is not the user's: it is not shown.
  expect(page.text).not.toContain("Ask operations to purge the archive row.");

  // A declaration without such a rule leaves nothing to do, and the page says nothing.
  const other = await post(jar, { action: "withdraw", declaration: "newsletter" });
  expect(other.headers.get("location")).toBe(POLICY);
  expect((await view(POLICY, { jar })).text).not.toContain("What is left for you to do");
  // The guidance is the policy's. It names a declaration, never a party; a name that is no
  // declaration shows nothing.
  expect((await view(`${POLICY}?withdrawn=%3Cscript%3E`, { jar })).text).not.toContain(
    'id="guidance"',
  );
});

test("after an erasure request the policy page shows the guidance of every declaration", async () => {
  const jar = new Jar();
  await choose(jar, "only_required");
  const erased = await post(jar, { action: "erase" });
  const page = await view(erased.headers.get("location") ?? "", { jar });
  expect(page.text).toContain("Your request was recorded.");
  expect(page.text).toContain("What is left for you to do");
  expect(page.text).toContain("Sign in at the analytics provider and delete your profile.");
  expect(page.text).not.toContain("Ask operations to purge the archive row.");
});
