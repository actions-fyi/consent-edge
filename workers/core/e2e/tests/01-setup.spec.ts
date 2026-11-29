import { OTHER_ADMIN, PRIVACY_CONTACT, admin } from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

test.describe("admin dashboard: setup", () => {
  test("without a sign-in the dashboard explains itself and shows nothing", async ({ page }) => {
    await page.goto("/admin/");
    await expect(page.getByRole("heading", { name: "Sign-in required" })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await shot(page, "admin-sign-in-required");
  });

  test("completing setup names the privacy contact and clears the banner", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/");

    const banner = page.getByTestId("setup-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Setup is not complete");
    await expect(page.getByTestId("identity")).toContainText(PRIVACY_CONTACT);
    await shot(page, "admin-overview-before-setup");

    // The banner stays on every view until setup is complete.
    await page.getByRole("link", { name: "Apps", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
    await expect(banner).toBeVisible();

    await banner.getByRole("link", { name: "Complete setup" }).click();
    await expect(page.getByRole("heading", { name: "Setup", level: 1 })).toBeVisible();

    // The privacy contact is required: the wizard does not go on without it.
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("Enter the privacy contact to go on.")).toBeVisible();
    await expect(page.getByLabel("Privacy contact", { exact: true })).toHaveAttribute(
      "aria-invalid",
      "true",
    );

    await page.getByRole("button", { name: "Use my sign-in" }).click();
    await expect(page.getByLabel("Privacy contact", { exact: true })).toHaveValue(PRIVACY_CONTACT);
    await shot(page, "admin-setup-step-contact");
    await page.getByRole("button", { name: "Next" }).click();

    await page.getByLabel("Languages").fill("en, de");
    await page.getByRole("button", { name: "Next" }).click();

    await page.getByLabel("Name of the controller").fill("Acme Shop GmbH");
    await page.getByLabel("Postal address").fill("Beispielstraße 1, 10115 Berlin");
    await page.getByLabel("Contact email address").fill("privacy@example.org");
    await shot(page, "admin-setup-step-controller");
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.getByRole("heading", { name: "Check and finish" })).toBeVisible();
    await expect(banner).toBeVisible();
    await page.getByRole("button", { name: "Finish setup" }).click();

    await expect(page.getByText("Saved. The setup is complete.")).toBeVisible();
    await expect(banner).toHaveCount(0);

    // It is core that knows, not the page.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Setup", level: 1 })).toBeVisible();
    await expect(banner).toHaveCount(0);
    const status = await admin<{
      complete: boolean;
      settings: { privacyContact: string; locales: string[]; variables: Record<string, string> };
    }>("/setup");
    expect(status.complete).toBe(true);
    expect(status.settings.privacyContact).toBe(PRIVACY_CONTACT);
    expect(status.settings.locales).toEqual(["en", "de"]);
    expect(status.settings.variables["controller.name"]).toBe("Acme Shop GmbH");
    await context.close();
  });

  test("only the privacy contact can name another one", async ({ browser }) => {
    const context = await adminContext(browser, OTHER_ADMIN);
    const page = await context.newPage();
    await page.goto("/admin/setup");
    await page.getByLabel("Privacy contact", { exact: true }).fill(OTHER_ADMIN);
    for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("alert")).toContainText("Only the privacy contact can do this.");
    await context.close();
  });

  test("the dashboard is available in German", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/");
    await page.getByRole("button", { name: "Deutsch" }).click();
    await expect(page.getByRole("heading", { name: "Übersicht", level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/lang=de/);
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    // The choice travels in the URL: nothing is stored in the browser.
    await page.getByRole("link", { name: "Fassungen", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/policy\?lang=de/);
    expect(await page.evaluate(() => window.localStorage.length + document.cookie.length)).toBe(0);
    await context.close();
  });
});
