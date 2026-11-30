import { OTHER_ADMIN, PRIVACY_CONTACT, admin } from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

interface Status {
  complete: boolean;
  settings: {
    privacyContact: string;
    variables: Record<string, string>;
    rightsSections: { jurisdiction: string[]; locale: string | null; markdown: string }[];
  };
}

test.describe("admin dashboard: setup", () => {
  test("without a sign-in the dashboard explains itself and shows nothing", async ({ page }) => {
    await page.goto("/admin/");
    await expect(page.getByRole("heading", { name: "Sign-in required" })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await shot(page, "admin-sign-in-required");
  });

  test("setup needs a privacy contact and takes the template variable values", async ({
    browser,
  }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/");

    const banner = page.getByTestId("setup-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Setup is not complete");
    await expect(page.getByTestId("identity")).toContainText(PRIVACY_CONTACT);
    await shot(page, "admin-overview-before-setup");

    // The banner stays on every view until setup is complete.
    await page.getByRole("link", { name: "Sites", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sites", level: 1 })).toBeVisible();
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
    await expect(page.getByRole("heading", { name: "Privacy contact", level: 2 })).toBeVisible();

    await page.getByRole("button", { name: "Use my sign-in" }).click();
    await expect(page.getByLabel("Privacy contact", { exact: true })).toHaveValue(PRIVACY_CONTACT);
    await shot(page, "admin-setup-contact");
    await page.getByRole("button", { name: "Next" }).click();

    // Template variables: the controller's details are offered, more can be added.
    await expect(page.getByRole("heading", { name: "Template variables" })).toBeVisible();
    await page.getByLabel("Value of controller.name").fill("Acme Shop GmbH");
    await page.getByLabel("Value of controller.address").fill("Beispielstraße 1, 10115 Berlin");
    await page.getByLabel("Value of controller.email").fill("privacy@example.org");
    await page.getByRole("button", { name: "Add a variable" }).click();
    await page.getByLabel("Variable", { exact: true }).last().fill("dpo.name");
    await page.getByLabel("Value of dpo.name").fill("Ada Example");
    await shot(page, "admin-setup-variables");
    await page.getByRole("button", { name: "Next" }).click();

    // Rights sections: none are shipped; the deployment writes its own.
    await expect(page.getByRole("heading", { name: "Rights sections", level: 2 })).toBeVisible();
    await page.getByRole("button", { name: "Add a rights section" }).click();
    await page.getByLabel("Applies in").fill("EU");
    await page
      .getByLabel("Text", { exact: true })
      .fill(
        "## Your rights\n\nYou can ask {{controller.name}} for access, correction and erasure.",
      );
    await shot(page, "admin-setup-rights");
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.getByRole("heading", { name: "Check and finish" })).toBeVisible();
    await expect(page.getByText("Ada Example")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your rights" })).toBeVisible();
    await expect(banner).toBeVisible();
    await shot(page, "admin-setup-review");
    await page.getByRole("button", { name: "Finish setup" }).click();

    await expect(page.getByText("Saved. The setup is complete.")).toBeVisible();
    await expect(banner).toHaveCount(0);

    // It is core that knows, not the page.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Setup", level: 1 })).toBeVisible();
    await expect(banner).toHaveCount(0);
    const status = await admin<Status>("/setup");
    expect(status.complete).toBe(true);
    expect(status.settings.privacyContact).toBe(PRIVACY_CONTACT);
    expect(status.settings.variables).toEqual({
      "controller.name": "Acme Shop GmbH",
      "controller.address": "Beispielstraße 1, 10115 Berlin",
      "controller.email": "privacy@example.org",
      "dpo.name": "Ada Example",
    });
    expect(status.settings.rightsSections).toEqual([
      {
        jurisdiction: ["EU"],
        locale: null,
        markdown:
          "## Your rights\n\nYou can ask {{controller.name}} for access, correction and erasure.",
      },
    ]);
    await context.close();
  });

  test("only the privacy contact names another one or changes the values", async ({ browser }) => {
    const context = await adminContext(browser, OTHER_ADMIN);
    const page = await context.newPage();
    await page.goto("/admin/setup");
    await page.getByRole("button", { name: "Next" }).click();
    // The values are shown, with who may change them.
    await expect(page.getByRole("note")).toContainText(
      `Only the privacy contact (${PRIVACY_CONTACT}) changes these values`,
    );
    await page.getByLabel("Value of controller.name").fill("Somebody Else Ltd");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("alert")).toContainText("Only the privacy contact can do this.");

    await page.getByRole("button", { name: /^1\./ }).click();
    await page.getByLabel("Privacy contact", { exact: true }).fill(OTHER_ADMIN);
    for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("alert")).toContainText("Only the privacy contact can do this.");
    const status = await admin<Status>("/setup");
    expect(status.settings.privacyContact).toBe(PRIVACY_CONTACT);
    expect(status.settings.variables["controller.name"]).toBe("Acme Shop GmbH");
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
    await expect(page.getByRole("heading", { name: "Fassungen", level: 1 })).toBeVisible();
    expect(await page.evaluate(() => window.localStorage.length + document.cookie.length)).toBe(0);
    await context.close();
  });
});
