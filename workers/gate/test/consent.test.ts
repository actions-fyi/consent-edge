import {
  CONSENT_HEADER,
  problemCode,
  verifyConsentProof,
  verifyConsentReceipt,
  verifyConsentToken,
  verifyVisitorCookie,
  type Problem,
} from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { loadKeys } from "../src/keys.ts";
import { APP } from "./support/fixtures.ts";
import {
  api,
  call,
  choose,
  clickCapture,
  consentsOf,
  core,
  coreState,
  Jar,
  jsonPage,
  origin,
  originSeen,
  pageData,
  setUp,
  SITE,
  view,
  visitorOf,
} from "./support/harness.ts";

const CONSENT = "/.well-known/consentedge/consent";

beforeEach(async () => {
  await setUp();
});

function recorded(jar: Jar, count = 1) {
  return consentsOf(visitorOf(jar), count);
}

test("the consent page shows the policy with every optional box unselected", async () => {
  const page = await view(`${CONSENT}?return=%2Fstats`);
  expect(page.status).toBe(200);
  expect(page.headers.get("cache-control")).toBe("no-store");
  // The policy is rendered: variables filled, the jurisdiction applied, consentedge's section added.
  expect(page.text).toContain("Questions go to Jo Privacy.");
  expect(page.text).not.toContain("{{");
  expect(page.text).not.toContain("California residents");
  expect(page.text).toContain("consentedge");
  const boxes = [...page.text.matchAll(/<input type="checkbox"[^>]*>/g)].map((match) => match[0]);
  // Germany: the declaration for California is not shown; an organisation's is not a visitor's.
  expect(boxes.map((box) => /value="([^"]+)"/.exec(box)?.[1])).toEqual([
    "newsletter",
    "performance-tracking",
    "heatmaps",
  ]);
  expect(boxes.every((box) => !/\bchecked\b/.test(box))).toBe(true);
  expect(pageData(page).echo.offered).toEqual(["heatmaps", "newsletter", "performance-tracking"]);
  expect(pageData(page).return).toBe("/stats");
});

test("the buttons stand below the policy, and the first two are equally prominent", async () => {
  const page = await view(CONSENT);
  const policyEnd = page.text.indexOf("</article>");
  const buttons = [
    ...page.text.matchAll(/<button type="button" class="([^"]+)" data-button="([^"]+)">([^<]+)</g),
  ];
  expect(buttons.map((match) => [match[2], match[1], match[3]])).toEqual([
    ["allow_all", "primary", "Allow all"],
    ["only_required", "primary", "Only required"],
    ["allow_selected", "secondary", "Allow selected"],
  ]);
  expect(buttons.every((match) => (match.index ?? 0) > policyEnd)).toBe(true);
  expect(page.text.lastIndexOf('type="checkbox"')).toBeLessThan(policyEnd);
});

test("the page asks nobody but the site for anything", async () => {
  const page = await view(CONSENT);
  const csp = page.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).not.toContain("unsafe-inline");
  expect(page.text).not.toMatch(/<(script|link|img)[^>]+(src|href)="https?:/);
  expect(page.text).toContain("prefers-color-scheme: dark");
  expect(page.text).toContain('<html lang="en">');
});

test("a German policy gets a German page", async () => {
  const { PRIVACY_MD } = await import("./support/fixtures.ts");
  await core({
    reset: true,
    policy: {
      content: PRIVACY_MD.replace("locale: en", "locale: de"),
      variables: { "contact.name": "Jo" },
    },
  });
  const page = await view(CONSENT);
  expect(page.text).toContain('<html lang="de">');
  expect(page.text).toContain(">Alle erlauben<");
  expect(page.text).toContain(">Nur erforderliche<");
  expect(page.text).toContain(">Auswahl erlauben<");
  expect(page.text).toContain("Ihre Datenschutz-Auswahl");
});

test("a choice sets the visitor cookie, and the record with its proof reaches core", async () => {
  const jar = new Jar();
  // Nothing identifies the visitor before the choice.
  const page = await view(CONSENT, { jar });
  expect(page.setCookies).toEqual([]);

  const chosen = await choose(jar, "allow_all");
  expect(chosen.status).toBe(200);
  expect(chosen.json<{ redirect: string }>().redirect).toBe("/");
  const [setCookie] = chosen.setCookies;
  expect(setCookie).toMatch(
    /^__Host-consentedge=[^;]+; Path=\/; Max-Age=34560000; HttpOnly; SameSite=Lax; Secure$/,
  );

  const keys = await loadKeys(env);
  const cookie = await verifyVisitorCookie(jar.cookies.get("__Host-consentedge") ?? "", keys.jwks, {
    issuer: SITE,
  });
  expect(cookie.claims.sub).toMatch(/^device:[A-Za-z0-9_-]{22}$/);
  expect(cookie.claims.st.consentVersion).toBe(1);
  expect(Object.keys(cookie.claims.st.grants).toSorted()).toEqual([
    "heatmaps",
    "newsletter",
    "performance-tracking",
  ]);

  const { state, consents } = await recorded(jar);
  const [event] = consents;
  expect(event).toMatchObject({
    type: "consent",
    app: APP,
    subject: cookie.claims.sub,
    origin: "gate",
    version: 1,
    granted: ["heatmaps", "newsletter", "performance-tracking"],
    context: { locale: "en", region: "DE", gpc: false },
  });
  expect(event && "actor" in event).toBe(false);
  // What core received verifies with the schema package's verifier, independently of the double.
  const sent = state.proofs[event?.id ?? ""];
  expect(sent).toBeDefined();
  if (!sent || !event) return;
  expect(await verifyConsentProof(sent.event as typeof event, sent.proof)).toMatchObject({
    ok: true,
  });
  expect(sent.proof).toMatchObject({
    surface: "consent_page",
    endReached: true,
    activation: "pointer",
    landing: { x: 312, y: 905 },
    pressedAt: 871,
    button: { id: "allow_all", text: "Allow all" },
  });
  await expect(
    verifyConsentReceipt(sent.receipt, sent.event, keys.jwks, { issuer: SITE }),
  ).resolves.toMatchObject({ iss: SITE, evt: event.id });
});

test("after the choice the page is forwarded with a consent token the app can verify", async () => {
  await origin({ pages: { "/api/stats": jsonPage({ views: 1 }, "performance-tracking") } });
  const jar = new Jar();
  await choose(jar, "allow_all");
  const answer = await api("/api/stats", { jar });
  expect(answer.status).toBe(200);
  const seen = (await originSeen()).at(-1);
  const keys = await loadKeys(env);
  const claims = await verifyConsentToken(
    seen?.headers[CONSENT_HEADER.toLowerCase()] ?? "",
    keys.jwks,
    {
      issuer: SITE,
      audience: APP,
    },
  );
  expect(claims.sub).toMatch(/^device:/);
  expect(claims.ent).toEqual([
    "account",
    "consentedge",
    "heatmaps",
    "newsletter",
    "performance-tracking",
  ]);
  expect(claims.jur).toMatchObject({ country: "DE" });
  expect(claims.gpc).toBe(false);
  expect(claims.st.grants["performance-tracking"]).toMatchObject({ state: "granted", revision: 2 });
  // The visitor is not asked again for the same policy version.
  expect((await view("/", { jar })).status).toBe(200);
});

test('"Only required" grants nothing, is remembered, and is not asked again', async () => {
  const jar = new Jar();
  const chosen = await choose(jar, "only_required");
  expect(chosen.status).toBe(200);
  const { consents } = await recorded(jar);
  expect(consents[0]).toMatchObject({ granted: [] });
  expect(Object.keys((consents[0] as { offered: object }).offered).toSorted()).toEqual([
    "heatmaps",
    "newsletter",
    "performance-tracking",
  ]);
  expect((await view("/", { jar })).status).toBe(200);
  // An API request for a declined declaration is still refused.
  expect((await api("/api/stats", { jar })).status).toBe(403);
  // A page whose route needs the declined declaration asks for it.
  const page = await view("/stats", { jar });
  expect(page.headers.get("location")).toBe(`${CONSENT}?return=%2Fstats`);
});

test('"Allow selected" grants the ticked boxes, without one whose dependency is not ticked', async () => {
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter", "heatmaps", "account", "nope"] });
  const { consents } = await recorded(jar);
  expect(consents[0]).toMatchObject({ granted: ["newsletter"] });
  const answer = await api("/api/stats", { jar });
  expect(answer.status).toBe(403);
});

test("a second choice keeps the visitor's ID and raises the consent version", async () => {
  const jar = new Jar();
  await choose(jar, "only_required");
  const first = jar.cookies.get("__Host-consentedge");
  await choose(jar, "allow_all");
  const keys = await loadKeys(env);
  const before = await verifyVisitorCookie(first ?? "", keys.jwks);
  const after = await verifyVisitorCookie(jar.cookies.get("__Host-consentedge") ?? "", keys.jwks);
  expect(after.claims.sub).toBe(before.claims.sub);
  expect(after.claims.st.consentVersion).toBe(2);
  const { consents } = await recorded(jar, 2);
  expect(new Set(consents.map((event) => event.subject)).size).toBe(1);
});

test("a choice for a policy that is no longer in force is refused, so the page asks again", async () => {
  const chosen = await choose(new Jar(), "allow_all", {
    change: (body) => {
      body["version"] = 7;
    },
  });
  expect(chosen.status).toBe(409);
  expect(chosen.setCookies).toEqual([]);
  const other = await choose(new Jar(), "allow_all", {
    change: (body) => {
      body["offered"] = ["newsletter"];
    },
  });
  expect(other.status).toBe(409);
});

test("an interaction that does not verify is refused and nothing is recorded", async () => {
  const outside = await choose(new Jar(), "allow_all", {
    change: (body) => {
      const capture = clickCapture("allow_all", "Allow all");
      capture["samples"] = [
        ["d", 100, 10, 10],
        ["u", 180, 10, 10],
      ];
      body["capture"] = capture;
    },
  });
  expect(outside.status).toBe(422);
  const problem = outside.json<Problem & { failures: string[] }>();
  expect(problemCode(problem)).toBe("invalid_proof");
  expect(problem.failures).toEqual(["landing_outside_button", "press_outside_button"]);
  expect(outside.setCookies).toEqual([]);

  const otherButton = await choose(new Jar(), "allow_all", {
    change: (body) => {
      body["capture"] = clickCapture("only_required", "Only required");
    },
  });
  expect(otherButton.status).toBe(400);
  expect((await coreState()).events).toEqual([]);
});

test("a keyboard press with a single key sample is a valid consent", async () => {
  const jar = new Jar();
  const chosen = await choose(jar, "only_required", {
    change: (body) => {
      body["capture"] = {
        ...clickCapture("only_required", "Only required"),
        samples: [["k", 2400, "e"]],
        activation: "keyboard",
      };
    },
  });
  expect(chosen.status).toBe(200);
  const { state, consents } = await recorded(jar);
  expect(state.proofs[consents[0]?.id ?? ""]?.proof).toMatchObject({
    activation: "keyboard",
    landing: null,
    endReached: false,
    summary: { samples: 1, keys: 1, inputs: ["keyboard"] },
  });
});

test("a choice is taken only from a page of this site", async () => {
  const cross = await choose(new Jar(), "allow_all", {
    headers: { "sec-fetch-site": "cross-site" },
  });
  expect(cross.status).toBe(403);
  const malformed = await call(CONSENT, {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin" },
    body: "{",
  });
  expect(malformed.status).toBe(400);
});

test("the page to return to is a path of this site, never another site", async () => {
  for (const target of [
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "javascript:1",
  ]) {
    const page = await view(`${CONSENT}?return=${encodeURIComponent(target)}`);
    expect(pageData(page).return).toBe("/");
  }
  const chosen = await choose(new Jar(), "allow_all", {
    change: (body) => {
      body["return"] = "https://evil.example/";
    },
  });
  expect(chosen.json<{ redirect: string }>().redirect).toBe("/");
});
