import { beforeEach, expect, test } from "vitest";
import { PRIVACY_MD, PRIVACY_MD_V2, VARIABLES } from "./support/fixtures.ts";
import {
  age,
  api,
  call,
  choose,
  core,
  coreState,
  html,
  Jar,
  jsonPage,
  origin,
  originSeen,
  originSeenAll,
  setUp,
  until,
  view,
} from "./support/harness.ts";

const POLICY = "/.well-known/consentedge/policy";

beforeEach(async () => {
  await setUp();
});

test("the policy is served as rendered for this visitor, with current choices", async () => {
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  const page = await view(POLICY, { jar });
  expect(page.status).toBe(200);
  expect(page.text).toContain("<h1>Privacy policy</h1>");
  expect(page.text).toContain("Version 1");
  // Variables are filled, the jurisdiction is applied, nothing of the file's comments is left.
  expect(page.text).toContain("Write to Jo Privacy with any question.");
  expect(page.text).not.toContain("consentedge:declaration");
  expect(page.text).not.toContain("California residents");
  expect(page.text).not.toContain("Local offers");
  // The rights section for the place, and consentedge's own section.
  expect(page.text).toContain("General Data Protection Regulation");
  expect(page.text).toContain("consentedge");
  // No box to tick: the choices are stated.
  expect(page.text).not.toContain('type="checkbox"');
  const choices = Object.fromEntries(
    [...page.text.matchAll(/<li data-declaration="([^"]+)" data-choice="([^"]+)">/g)].map(
      (match) => [match[1], match[2]],
    ),
  );
  expect(choices).toEqual({
    newsletter: "granted",
    "performance-tracking": "declined",
    heatmaps: "declined",
    "team-reports": "none",
    // Active only in the portal: the visitor was not there and was not asked for it.
    "portal-insights": "none",
  });
  expect(page.text).toContain("Your choice: allowed");
  // Only what stands has a control to withdraw it.
  expect([...page.text.matchAll(/name="action" value="withdraw"/g)]).toHaveLength(1);
  expect(page.text).toContain("Change your choices");
});

test("declarations are grouped by category, in the order of the base categories", async () => {
  const page = await view(POLICY);
  const headings = [...page.text.matchAll(/<section class="category"><h2>([^<]+)<\/h2>/g)].map(
    (match) => match[1],
  );
  expect(headings).toEqual(["Necessary", "Functionality", "Performance"]);
  // The text keeps its order around the declarations.
  const text = page.text;
  expect(text.indexOf("Example Ltd runs this site")).toBeLessThan(text.indexOf(">Necessary<"));
  expect(text.indexOf(">Performance<")).toBeLessThan(text.indexOf("Write to Jo Privacy"));
});

test("the policy is served as Markdown to a client that asks for it", async () => {
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  const answer = await call(POLICY, {
    jar,
    headers: { accept: "text/markdown" },
    cf: { country: "US", regionCode: "CA" },
  });
  expect(answer.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(answer.text).toMatch(
    /^# Privacy policy\n\nExample Ltd runs this site\. Questions go to Jo Privacy\./,
  );
  expect(answer.text).toContain("California residents can also opt out of the sale of this data.");
  expect(answer.text).toContain(
    "## Newsletter\n\nWe send you our newsletter.\n\n**Your choice:** allowed",
  );
  expect(answer.text).toContain("## Your rights in California");
  expect(answer.text).not.toContain("<!--");
});

test("the app's served PRIVACY.md is observed and new content is handed to core, once", async () => {
  await api("/");
  const observed = await until(async () => {
    const all = (await coreState()).observed;
    return all.length > 0 && all;
  }, "the observed policy");
  expect(observed).toHaveLength(1);
  expect(observed[0]?.content).toBe(PRIVACY_MD);
  expect(observed[0]?.observedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  // The same content is not sent again.
  await age();
  await api("/");
  await api("/");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect((await coreState()).observed).toHaveLength(1);

  // The app deploys a new text: core hears of it, and the version in force stays in force.
  await origin({ privacy: PRIVACY_MD_V2 });
  await age();
  await api("/");
  await until(async () => (await coreState()).observed.length === 2, "the new content");
  expect((await coreState()).observed[1]?.content).toBe(PRIVACY_MD_V2);
  await age();
  const page = await view("/.well-known/consentedge/consent");
  expect(page.text).toContain("Version 1");
  expect(page.text).not.toContain("Surveys");
});

test("the documents of the app under the reserved prefix pass through", async () => {
  const privacy = await call("/.well-known/consentedge/PRIVACY.md");
  expect(privacy.text).toBe(PRIVACY_MD);
  expect(privacy.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  const routes = await call("/.well-known/consentedge/routes.json");
  expect(routes.json<{ app: string }>().app).toBe("example");
});

test("no page view waits for core: a held policy is used while core is away", async () => {
  await origin({ pages: { "/api/items/1": jsonPage({}, "account") } });
  expect((await api("/api/items/1")).status).toBe(200);
  await age();
  await core({ fail: 50 });
  const started = Date.now();
  const answer = await view("/.well-known/consentedge/consent");
  expect(answer.status).toBe(200);
  expect(answer.text).toContain("Version 1");
  expect(Date.now() - started).toBeLessThan(1500);
  // The refresh was tried after the response.
  const state = await coreState();
  expect(state.requests.some((request) => request.status === 503)).toBe(true);
});

test("while no policy version is in force nothing optional is offered and nobody is asked", async () => {
  await setUp({ policy: false });
  await origin({
    pages: {
      "/": html("<h1>Home</h1>", ""),
      "/api/items/1": jsonPage({}, "account"),
    },
  });
  // A page that reaches no declaration is forwarded; it is not interrupted.
  expect((await view("/")).status).toBe(200);
  // An endpoint whose declaration no approved version offers fails.
  expect((await api("/api/items/1")).status).toBe(503);
  // Without declarations no cookie is declared: none is forwarded.
  await view("/", { headers: { cookie: "session=s; theme=dark" } });
  expect((await originSeen()).at(-1)?.headers["cookie"]).toBeUndefined();
  expect((await view("/.well-known/consentedge/consent")).status).toBe(503);
  const policy = await view(POLICY);
  expect(policy.status).toBe(503);
  expect(policy.text).toContain("no approved privacy policy yet");
});

test("a text that is not the one core hashed is not served as the approved policy", async () => {
  // The double is told a policy for another app: the middleware does not use it.
  await setUp({ policy: false });
  await fetch("https://core.test/__control", {
    method: "POST",
    body: JSON.stringify({
      app: "other",
      policy: { content: PRIVACY_MD.replace("app: example", "app: other"), variables: VARIABLES },
    }),
  });
  expect((await view(POLICY)).status).toBe(503);
});

test("a site without the SDK serves the policy authored in core and fetches nothing from the app", async () => {
  const vars = { POLICY_SOURCE: "authored" };
  const page = await view(POLICY, { vars });
  expect(page.status).toBe(200);
  expect(page.text).toContain("We keep your email address to sign you in.");
  await origin({ pages: { "/landing": html("<h1>Landing</h1>") } });
  const jar = new Jar();
  await choose(jar, "only_required", { vars });
  expect((await view("/landing", { jar, vars })).status).toBe(200);
  expect((await originSeenAll()).map((request) => request.path)).toEqual(["/landing"]);
  // Without a route map there is nothing to compare: no drift is reported.
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect((await coreState()).drift).toEqual([]);
});
