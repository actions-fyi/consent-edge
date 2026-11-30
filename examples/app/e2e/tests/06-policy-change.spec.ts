import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { approve, versions, versionsIn } from "../support/core.ts";
import { cli, edit, read } from "../support/project.ts";
import {
  answerConsent,
  eventOf,
  HOME,
  ON_CONSENT_PAGE,
  readToTheEnd,
  visitorOf,
} from "../support/site.ts";

const VIEW = { data: { path: "/products/tea" } };

test.describe("the app changes its PRIVACY.md", () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    // A visitor who allowed everything under the first version.
    context = await browser.newContext();
    page = await context.newPage();
    await answerConsent(page, "Allow all");
    await eventOf(await visitorOf(context), "consent");
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("the CLI asks for a raised revision, raises it and writes the build", async () => {
    // The statistics get one more cookie, and their text says so.
    edit("PRIVACY.md", "cookies: _stats_*", "cookies: _stats_*, _visit");
    edit(
      "PRIVACY.md",
      "tells one browser from\nanother.",
      "tells one browser from\nanother, and the cookie `_visit` one visit from the next.",
    );
    const check = await cli("check");
    expect(check.code).toBe(1);
    expect(check.stdout).toMatch(/revision/i);
    expect(check.stdout).toContain("analytics");

    const update = await cli("update");
    expect(update.code, update.stdout + update.stderr).toBe(0);
    // A new cookie pattern of an optional declaration is a breaking change: revision 2.
    expect(read("PRIVACY.md")).toMatch(/id: analytics\nrevision: 2\n/);
    expect(read("src/consentedge.build.ts")).toContain("_visit");
    expect((await cli("check")).code).toBe(0);
  });

  test("the new content is a pending version while the old one stays in force", async () => {
    // The app is deployed again; the middleware reads its PRIVACY.md within its cache period.
    await expect(async () => {
      await page.request.get("/api/me");
      expect((await versions()).length).toBe(2);
    }).toPass({ timeout: 60_000 });
    const [second, first] = await versions();
    expect(second).toMatchObject({ number: 2, state: "pending", source: "served" });
    expect(first).toMatchObject({ number: 1, state: "in_force" });
    expect(
      second?.declarations.find((declaration) => declaration.id === "analytics"),
    ).toMatchObject({ revision: 2, cookies: ["_stats_*", "_visit"] });

    // The app keeps working with the existing permissions, and nobody is asked.
    await page.goto("/");
    await expect(page).toHaveURL(HOME);
    expect((await page.request.post("/api/views", VIEW)).status()).toBe(200);
    await page.goto("/.well-known/consentedge/policy");
    await expect(page.locator("main")).not.toContainText("_visit");
  });

  test("after approval the visitor is asked again, for the new version", async () => {
    await approve(2);
    expect(await versionsIn("in_force")).toEqual([2]);
    expect(await versionsIn("superseded")).toEqual([1]);

    await expect(async () => {
      await page.goto("/");
      await expect(page).toHaveURL(ON_CONSENT_PAGE, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.locator("#d-analytics")).toContainText("the cookie _visit one visit");
    await expect(page.locator(".meta")).toContainText("Version 2");
    // The grant for the old revision does not carry over: the endpoint is closed until asked.
    expect((await page.request.post("/api/views", VIEW)).status()).toBe(403);

    await readToTheEnd(page);
    await page.getByRole("button", { name: "Allow all", exact: true }).click();
    await expect(page).toHaveURL(HOME);
    const consent = await eventOf(
      await visitorOf(context),
      "consent",
      (event) => event.version === 2,
    );
    expect(consent.offered["analytics"]).toMatchObject({ revision: 2 });
    expect((await page.request.post("/api/views", VIEW)).status()).toBe(200);
    // And not again for this version.
    await page.reload();
    await expect(page).toHaveURL(HOME);
  });
});
