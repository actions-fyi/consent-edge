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
  html,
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
    /^__Host-consentedge=[^;]+; Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure$/,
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
  // A page whose route needs the declined declaration is served all the same: the visitor
  // answered this policy version and is not asked again, and no page depends on consent.
  await origin({ pages: { "/stats": html("<h1>Stats</h1>", "") } });
  const page = await view("/stats", { jar });
  expect(page.status).toBe(200);
  expect(page.text).toContain("<h1>Stats</h1>");
  expect(page.headers.get("location")).toBeNull();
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
  // What was declined is not asked again for this version. The visitor allows it later from the
  // policy page, on a consent page that offers exactly that declaration.
  const again = await view(CONSENT, { jar });
  expect(again.status).toBe(302);
  const changed = await choose(jar, "allow_all", { page: `${CONSENT}?switch=newsletter` });
  expect(changed.status).toBe(200);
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
        // The press is dated a moment after the page was served, as it happened.
        samples: [["k", 1200, "e"]],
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

test("a choice is taken only with the token of a page the middleware served, and once", async () => {
  const jar = new Jar();
  let sent: Record<string, unknown> = {};
  const first = await choose(jar, "allow_all", {
    change: (body) => {
      sent = body;
    },
  });
  expect(first.status).toBe(200);
  const { state, consents } = await recorded(jar);
  // The proof names the page token, so the receipt covers it.
  const proof = state.proofs[consents[0]?.id ?? ""]?.proof as { page?: string } | undefined;
  expect(proof?.page).toMatch(/^[0-9a-f]{32}$/);

  const post = (body: Record<string, unknown>, from: Jar) =>
    call(CONSENT, {
      jar: from,
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    });
  // The same submission again, for the same visitor or for another: the token is used.
  for (const other of [jar, new Jar()]) {
    const replay = await post(sent, other);
    expect(replay.status).toBe(409);
    expect(replay.setCookies.some((cookie) => /^__Host-consentedge=[^;]/.test(cookie))).toBe(false);
  }
  // Without a token, or with one that is made up, nothing is recorded.
  expect((await post({ ...sent, token: "" }, new Jar())).status).toBe(409);
  expect((await post({ ...sent, token: "a.b.c" }, new Jar())).status).toBe(409);
  const { token: _token, ...without } = sent;
  expect((await post(without, new Jar())).status).toBe(400);
  expect((await coreState()).events.filter((event) => event.type === "consent")).toHaveLength(1);
});

test("a page that a script fetched, or a frame shows, gets no token", async () => {
  for (const headers of [
    { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
    { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" },
  ]) {
    const page = await call(`${CONSENT}?return=%2F`, {
      headers: { accept: "text/html", ...headers },
    });
    expect(page.status).toBe(200);
    expect(pageData(page).echo.token).toBe("");
  }
  // A navigation gets one, and a browser that sends neither header is taken at its word.
  expect(pageData(await view(`${CONSENT}?return=%2F`)).echo.token).not.toBe("");
  const plain = await call(`${CONSENT}?return=%2F`, { headers: { accept: "text/html" } });
  expect(pageData(plain).echo.token).not.toBe("");
});

test("a token is for the page it was made for: its offer, and a press after it was served", async () => {
  // A press dated a minute after the page was shown, posted at once.
  const early = await choose(new Jar(), "allow_all", {
    change: (body) => {
      const capture = body["capture"] as { samples: [string, number, number, number][] };
      capture.samples = capture.samples.map(
        ([kind, t, x, y]) => [kind, t + 60_000, x, y] as [string, number, number, number],
      );
    },
  });
  expect(early.status).toBe(422);
  expect(early.json<{ failures: string[] }>().failures).toEqual(["too_early"]);
  expect(early.setCookies).toEqual([]);

  // The token of the plain page does not carry a choice for another offer.
  const other = await choose(new Jar(), "allow_all", {
    cf: { country: "US", regionCode: "CA" },
    headers: { "sec-gpc": "1" },
    change: (body) => {
      body["offered"] = ["performance-tracking"];
    },
  });
  expect(other.status).toBe(409);
});
