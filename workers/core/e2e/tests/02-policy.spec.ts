import {
  APP,
  OTHER_ADMIN,
  POLICY_CHANGED,
  POLICY_UNREVISED,
  PRIVACY_CONTACT,
  completeSetup,
  observePolicy,
  registerApp,
  versionsIn,
} from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

test.describe("admin dashboard: policy versions", () => {
  test.beforeAll(async () => {
    await completeSetup();
    await registerApp();
  });

  test("what the middleware reports waits for the privacy contact", async ({ browser }) => {
    const version = await observePolicy();
    expect(version.state).toBe("pending");

    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/");
    await expect(page.getByTestId("pending-count")).toHaveText("1");
    await page.getByRole("link", { name: "Review policy versions" }).click();

    const row = page
      .getByTestId("pending-versions")
      .getByRole("row", { name: /Version 1 of shop/ });
    await expect(row).toContainText("Served by the app");
    await shot(page, "admin-policy-pending");
    await row.getByRole("link", { name: "Version 1 of shop" }).click();

    await expect(page.getByRole("heading", { name: "Version 1 of shop", level: 1 })).toBeVisible();
    await expect(page.getByTestId("version-state")).toHaveText("Pending");
    await expect(
      page.getByText("No version is in force yet. All of the text is new."),
    ).toBeVisible();
    await expect(page.getByTestId("reasons").getByRole("listitem")).toHaveCount(3);
    await expect(page.getByTestId("reasons")).toContainText("Declaration added · newsletter");
    // A first version is all new text, declaration by declaration.
    await expect(page.getByTestId("diff-summary")).toContainText("Added: 5.");
    await expect(page.locator('[data-kind="added"]', { hasText: "newsletter" })).toContainText(
      "recipients: mailer.example",
    );

    // As it would be served: variables filled, the rights section and consentedge's own added.
    await page.getByRole("tab", { name: "As served" }).click();
    const served = page.getByTestId("served-text");
    await expect(served).toContainText("Acme Shop GmbH runs this shop.");
    await expect(served.getByRole("heading", { name: "Newsletter" })).toBeVisible();
    await page.getByLabel("Country of the visitor").fill("DE");
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(page.getByText(/Shown for DE, regional rule/)).toBeVisible();
    await shot(page, "admin-policy-as-served");

    await page.getByRole("tab", { name: "PRIVACY.md" }).click();
    await expect(page.getByTestId("source-text")).toContainText("<!-- consentedge:declaration");
    await expect(page.getByTestId("source-text")).toContainText("{{controller.name}}");
    await context.close();
  });

  test("an administrator who is not the privacy contact can read but not decide", async ({
    browser,
  }) => {
    const context = await adminContext(browser, OTHER_ADMIN);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${APP}/1`);
    await expect(page.getByText("Only the privacy contact of this site can approve")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Reject" })).toBeDisabled();
    await context.close();
  });

  test("the privacy contact approves, with a value for every variable", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${APP}/1`);
    await expect(page.getByText("You are the privacy contact of this site.")).toBeVisible();

    // The values are offered from the settings; what is approved is what stands here.
    const name = page.getByLabel("controller.name");
    await expect(name).toHaveValue("Acme Shop GmbH");
    await expect(page.getByLabel("controller.email")).toHaveValue("privacy@example.org");
    await name.fill("");
    await expect(page.getByTestId("missing-variables")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toBeDisabled();
    await name.fill("Acme Shop GmbH");
    await shot(page, "admin-policy-decision");

    await page.getByRole("button", { name: "Approve" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("It comes into force at once");
    await dialog.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("version-state")).toHaveText("In force");
    await expect(page.getByText(`by ${PRIVACY_CONTACT} on`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

    const [inForce] = await versionsIn("in_force");
    expect(inForce?.number).toBe(1);
    expect(inForce?.variables).toMatchObject({
      "controller.name": "Acme Shop GmbH",
      "controller.email": "privacy@example.org",
    });
    await context.close();
  });

  test("a change that breaks a revision rule cannot be approved", async ({ browser }) => {
    const version = await observePolicy(POLICY_UNREVISED);
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${APP}/${version.number}`);
    await expect(page.getByTestId("version-tier")).toHaveText("Breaking");
    await expect(page.getByTestId("rule-violations")).toContainText(
      "A breaking change needs the declaration's revision raised",
    );
    await expect(page.getByTestId("rule-violations")).toContainText("product-analytics");
    await expect(page.getByRole("button", { name: "Approve" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Reject" })).toBeEnabled();
    await shot(page, "admin-policy-rule-violation");
    await context.close();
  });

  test("a new version shows its diff, its tier and the reasons, and replaces the one in force", async ({
    browser,
  }) => {
    const version = await observePolicy(POLICY_CHANGED);
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${APP}`);
    const rows = page.getByTestId("site-versions").locator("tbody tr");
    await expect(rows).toHaveCount(3);
    // The unapproved version before it was superseded at once; the first one is still in force.
    await expect(rows.nth(0)).toContainText("Pending");
    await expect(rows.nth(1)).toContainText("Superseded");
    await expect(rows.nth(2)).toContainText("In force");
    await expect(page.getByText("This app owns its policy")).toBeVisible();
    await shot(page, "admin-policy-site");

    await rows.nth(0).getByRole("link").click();
    await expect(page.getByTestId("version-tier")).toHaveText("Breaking");
    await expect(page.getByText("Compared with version 1.")).toBeVisible();
    const reasons = page.getByTestId("reasons");
    await expect(reasons.getByRole("listitem")).toHaveCount(3);
    await expect(reasons).toContainText("Text of the block changed · newsletter");
    await expect(reasons).toContainText("Cookie pattern added · product-analytics · _ga");
    await expect(reasons).toContainText("Revision raised · product-analytics");
    await expect(page.getByTestId("ask-again")).toContainText("product-analytics");
    await expect(page.getByTestId("rule-violations")).toHaveCount(0);

    // The diff names each changed declaration and marks the changed words.
    await expect(page.getByTestId("diff-summary")).toHaveText(
      "Sections changed: 2. Added: 0. Removed: 0. Unchanged: 3.",
    );
    const newsletter = page.locator('[data-kind="changed"]', { hasText: "newsletter" });
    await expect(newsletter.locator("ins")).toContainText("Twice");
    await expect(newsletter.locator("del")).toContainText("Once");
    const analytics = page.locator('[data-kind="changed"]', { hasText: "product-analytics" });
    await expect(analytics.locator("ins").first()).toContainText("2");
    await expect(analytics).toContainText("_ga");
    await expect(page.locator('[data-kind="unchanged"]')).toHaveCount(0);
    await page.getByLabel("Also show unchanged sections").check();
    await expect(page.locator('[data-kind="unchanged"]')).toHaveCount(3);
    await page.getByLabel("Also show unchanged sections").uncheck();
    await shot(page, "admin-policy-detail");

    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("version-state")).toHaveText("In force");
    expect((await versionsIn("in_force")).map((entry) => entry.number)).toEqual([version.number]);
    expect((await versionsIn("superseded")).map((entry) => entry.number)).toEqual([2, 1]);
    await context.close();
  });

  test("a rejected version never comes into force", async ({ browser }) => {
    const version = await observePolicy(POLICY_CHANGED.replace("Twice a month", "Every week"));
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${APP}/${version.number}`);
    await expect(page.getByTestId("version-tier")).toHaveText("Editorial");
    await page.getByRole("button", { name: "Reject" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("It will never come into force.");
    await dialog.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByTestId("version-state")).toHaveText("Rejected");
    expect((await versionsIn("in_force")).map((entry) => entry.number)).toEqual([3]);
    await context.close();
  });
});
