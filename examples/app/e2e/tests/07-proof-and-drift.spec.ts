import { expect, test } from "@playwright/test";
import { APP, drift } from "../support/core.ts";
import { cli, edit } from "../support/project.ts";
import { adminContext, answerConsent, eventOf, visitorOf } from "../support/site.ts";

test.describe("what the privacy contact sees", () => {
  test("the proof of a consent can be viewed in the admin dashboard", async ({
    page,
    context,
    browser,
  }) => {
    await answerConsent(page, "Allow all");
    const visitor = await visitorOf(context);
    const consent = await eventOf(visitor, "consent");

    const signedIn = await adminContext(browser);
    const dashboard = await signedIn.newPage();
    await dashboard.goto("/admin/records");
    await dashboard.locator("#f-subject").fill(visitor);
    await dashboard.getByLabel("Type").selectOption("consent");
    await dashboard.getByRole("button", { name: "Search" }).click();
    const rows = dashboard.getByTestId("records").locator("tbody tr");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("+analytics");
    await rows.getByRole("link", { name: /Proof of consent/ }).click();
    await expect(dashboard).toHaveURL(
      new RegExp(`/admin/records/${APP}/${encodeURIComponent(consent.id)}`),
    );

    await expect(dashboard.getByTestId("proof-verification")).toContainText("The proof verifies");
    await expect(dashboard.getByTestId("proof-receipt")).toContainText("Signature valid");
    await expect(dashboard.getByTestId("proof-receipt")).toContainText(
      "signed by the middleware of the site",
    );
    await expect(dashboard.getByTestId("proof-button-text")).toHaveText("“Allow all”");
    await expect(dashboard.getByTestId("proof-landing")).toContainText("within the button");
    await expect(dashboard.getByTestId("proof-read-verdict")).toHaveText(
      "The end of the policy was reached",
    );
    await expect(dashboard.getByTestId("proof-replay").getByTestId("replay-button")).toBeVisible();
    await signedIn.close();
  });

  test("a build deployed without the CLI is caught: by the check, and by the middleware", async ({
    page,
  }) => {
    await answerConsent(page, "Allow all");
    // Up to here the app and its route map agreed on every request of every test.
    const before = (await drift()).map((report) => report.kind);
    expect(before.filter((kind) => kind.startsWith("processed_"))).toEqual([]);
    expect(before).not.toContain("route_unmapped");

    // A developer makes an endpoint answer with the theme cookie, and skips `consentedge update`.
    edit(
      "src/routes.ts",
      'app.get("/api/me", async () => {',
      'app.get("/api/me", async () => {\n  if (Date.now() > 0) return respond(combine({ theme: readCookie("preferences", "theme") }));',
    );
    const check = await cli("check");
    expect(check.code).toBe(1);
    expect(check.stdout).toContain("Drift");
    expect(check.stdout).toContain("preferences");

    // Deployed anyway. The app says what it processed; the middleware compares it with the
    // route map, which does not list `preferences` for this endpoint, and reports the drift.
    await expect(async () => {
      expect(await (await page.request.get("/api/me")).json()).toHaveProperty("theme");
    }).toPass({ timeout: 30_000 });
    await expect
      .poll(async () => (await drift()).find((report) => report.kind === "processed_unmapped"), {
        timeout: 30_000,
      })
      .toMatchObject({ method: "GET", path: "/api/me", declarations: ["preferences"] });
  });
});
