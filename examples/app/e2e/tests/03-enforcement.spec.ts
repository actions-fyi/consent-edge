import { IDENTITY_HEADER, PROCESSED_HEADER } from "@consentedge/schema";
import { expect, test, type Page } from "@playwright/test";
import { findings, type FindingRecord } from "../support/core.ts";
import { APP_ORIGIN } from "../support/ports.ts";
import { answerConsent, cookieNames, feature, stored } from "../support/site.ts";

/** Waits until core holds a finding that fits; the middleware reports after the response. */
async function findingOf(fits: (finding: FindingRecord) => boolean): Promise<FindingRecord> {
  let found: FindingRecord | undefined;
  await expect
    .poll(async () => (found = (await findings()).find(fits)) !== undefined, { timeout: 20_000 })
    .toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}

const VIEW = { data: { path: "/products/tea" } };

/** The `src` of every script tag of the page that has one. */
const scriptSources = (page: Page): Promise<(string | null)[]> =>
  page.locator("script[src]").evaluateAll((all) => all.map((script) => script.getAttribute("src")));

test.describe("the middleware enforces the choice in front of the app", () => {
  test("an API request without the needed consent is rejected, and with it passes", async ({
    page,
    browser,
  }) => {
    await answerConsent(page, "Only required");
    const refused = await page.request.post("/api/views", VIEW);
    expect(refused.status()).toBe(403);
    expect(refused.headers()["content-type"]).toContain("application/problem+json");
    expect(await refused.json()).toMatchObject({
      type: expect.stringContaining("consent_required"),
      declarations: ["analytics"],
      consent: "/.well-known/consentedge/consent",
    });
    // A page that needs nothing optional is served, and the app leaves the features out.
    await expect(feature(page, "statistics")).toHaveText("statistics: off");

    const context = await browser.newContext();
    const allowed = await context.newPage();
    await answerConsent(allowed, "Allow all");
    const counted = await allowed.request.post("/api/views", VIEW);
    expect(counted.status()).toBe(200);
    expect(await counted.json()).toMatchObject({ path: "/products/tea" });
    await context.close();
  });

  test("what the app says it processed stays between the app and the middleware", async ({
    page,
  }) => {
    await answerConsent(page, "Allow all");
    // The app states the declarations a request processed. Asked directly, it shows.
    const direct = await fetch(`${APP_ORIGIN}/api/me`);
    expect(direct.headers.get(PROCESSED_HEADER)).toBe("");
    // The middleware reads the header, compares it with the route map and removes it.
    const counted = await page.request.post("/api/views", VIEW);
    expect(counted.status()).toBe(200);
    expect(Object.keys(counted.headers())).not.toContain(PROCESSED_HEADER.toLowerCase());
    expect(Object.keys(counted.headers())).not.toContain(IDENTITY_HEADER.toLowerCase());
    const home = await page.request.get("/", { headers: { accept: "text/html" } });
    expect(Object.keys(home.headers())).not.toContain(PROCESSED_HEADER.toLowerCase());
  });

  test("an undeclared cookie is stripped and an undeclared script removed; both are reported", async ({
    page,
    context,
  }) => {
    await answerConsent(page, "Allow all");
    // The app sets `legacy_tracker` on the home page. No declaration has a pattern for it.
    expect(await cookieNames(context)).not.toContain("legacy_tracker");
    expect(
      await findingOf((finding) => finding.kind === "cookie" && finding.name === "legacy_tracker"),
    ).toMatchObject({ decision: "unknown", where: { path: "/", source: "set_cookie" } });

    // The script tag of a host no declaration lists is not in the page the browser got.
    const sources = await scriptSources(page);
    expect(sources).toContain("/assets/stats.js");
    expect(sources.filter((source) => source?.includes("cdn.undeclared.example"))).toEqual([]);
    expect(
      await findingOf(
        (finding) =>
          finding.kind === "script" &&
          finding.host === "cdn.undeclared.example" &&
          finding.decision === "unknown",
      ),
    ).toMatchObject({ where: { path: "/", source: "html" } });
  });

  test("a declared script, cookie and storage key follow the consent to their declaration", async ({
    page,
    context,
    browser,
  }) => {
    // With consent: the statistics script runs, sets its cookie and its storage key.
    await answerConsent(page, "Allow all");
    await expect(page.locator("html")).toHaveAttribute("data-stats", "1");
    expect(await cookieNames(context)).toEqual(["_stats_id"]);
    expect(await stored(page)).toEqual({ "stats.visits": "1" });
    // The theme switch writes the cookie and the key of `preferences`.
    await page.getByRole("button", { name: "Switch theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await cookieNames(context)).toEqual(["_stats_id", "theme"]);
    expect(await stored(page)).toMatchObject({ "prefs.theme": "dark" });

    // Without: the script tags of the declarations are removed, and nothing is kept.
    const other = await browser.newContext();
    const refused = await other.newPage();
    await answerConsent(refused, "Only required");
    expect(await scriptSources(refused)).toEqual(["/.well-known/consentedge/gate.js"]);
    await expect(refused.locator("script[data-consentedge-declaration]")).toHaveCount(0);
    await expect(refused.locator("html")).not.toHaveAttribute("data-stats");
    expect(await cookieNames(other)).toEqual([]);
    expect(await stored(refused)).toEqual({});
    expect(
      await findingOf(
        (finding) =>
          finding.kind === "script" &&
          finding.decision === "blocked" &&
          finding.declaration === "analytics",
      ),
    ).toMatchObject({ where: { path: "/", source: "html" } });
    // A script that writes anyway is stopped by the page script, and reported.
    await refused.evaluate(() => {
      document.cookie = "_stats_id=late; Path=/";
      localStorage.setItem("stats.visits", "9");
    });
    expect(await cookieNames(other)).toEqual([]);
    expect(await stored(refused)).toEqual({});
    expect(
      await findingOf((finding) => finding.kind === "storage" && finding.name === "stats.visits"),
    ).toMatchObject({ decision: "blocked", declaration: "analytics" });
    await other.close();
  });
});
