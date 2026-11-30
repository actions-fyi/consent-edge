import { expect, test } from "@playwright/test";
import {
  answerConsent,
  cookieNames,
  eventOf,
  feature,
  grantedAtCore,
  HOME,
  POLICY_PATH,
  stored,
  visitorOf,
} from "../support/site.ts";

test.describe("withdrawal", () => {
  test("a withdrawal takes effect at once and expires the declaration's cookies and storage", async ({
    page,
    context,
  }) => {
    await answerConsent(page, "Allow all");
    await page.getByRole("button", { name: "Switch theme" }).click();
    expect(await cookieNames(context)).toEqual(["_stats_id", "theme"]);
    expect(await stored(page)).toEqual({ "prefs.theme": "dark", "stats.visits": "1" });
    const visitor = await visitorOf(context);

    // The permanent link on every page of the site leads to the policy with the choices.
    await page
      .locator('[data-consentedge="links"]')
      .getByRole("link", { name: "Privacy policy" })
      .click();
    const row = page.locator('li[data-declaration="analytics"]');
    await expect(row).toHaveAttribute("data-choice", "granted");
    await row.getByRole("button", { name: "Withdraw" }).click();
    await expect(page).toHaveURL(new RegExp(`${POLICY_PATH}$`));
    await expect(row).toHaveAttribute("data-choice", "withdrawn");

    // The cookie of the declaration went with the answer to the withdrawal. The others stay.
    expect(await cookieNames(context)).toEqual(["theme"]);
    // The request that follows is already decided without it.
    const refused = await page.request.post("/api/views", { data: { path: "/" } });
    expect(refused.status()).toBe(403);

    // On the next page the storage key is gone too, and the script is not in the page.
    await page.goto("/");
    await expect(page).toHaveURL(HOME);
    expect(await stored(page)).toEqual({ "prefs.theme": "dark" });
    await expect(page.locator("html")).not.toHaveAttribute("data-stats");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(feature(page, "statistics")).toHaveText("statistics: off");
    // Suggestions depend on the statistics: they are off with them.
    await expect(feature(page, "suggestions")).toHaveText("suggestions: off");
    await expect(feature(page, "themes")).toHaveText("themes: on");

    // The withdrawal is its own record at core.
    const withdrawal = await eventOf(visitor, "withdrawn");
    expect(withdrawal).toMatchObject({ origin: "gate", declarations: ["analytics"] });
    expect(await grantedAtCore(visitor)).toEqual(["loyalty", "preferences", "recommendations"]);
  });

  test("the visitor is not asked again for the same version of the policy", async ({ page }) => {
    await answerConsent(page, "Only required");
    for (const path of ["/", "/?again=1"]) {
      await page.goto(path);
      await expect(page).toHaveURL(`${HOME.slice(0, -1)}${path}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Example shop");
    }
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Example shop");
  });
});
