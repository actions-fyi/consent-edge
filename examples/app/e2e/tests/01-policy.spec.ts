import { expect, test } from "@playwright/test";
import { admin, APP, PRIVACY_CONTACT, setUpCore, versions, versionsIn } from "../support/core.ts";
import { adminContext, HOME, ON_CONSENT_PAGE } from "../support/site.ts";
import { read } from "../support/project.ts";

test.describe("the app's PRIVACY.md becomes the policy in force", () => {
  test.beforeAll(async () => {
    await setUpCore();
  });

  test("the middleware observes the PRIVACY.md and core keeps it as a pending version", async ({
    page,
  }) => {
    // Any request makes the middleware read what the app serves, after the response.
    await page.goto("/");
    await expect.poll(async () => (await versions()).length).toBe(1);
    const [version] = await versions();
    expect(version).toMatchObject({ app: APP, number: 1, source: "served", state: "pending" });
    expect(version?.declarations.map((declaration) => declaration.id)).toEqual([
      "account",
      "analytics",
      "loyalty",
      "order-updates",
      "orders",
      "preferences",
      "recommendations",
      "team",
    ]);
    // Core keeps the text exactly as the app's repository has it, variables unfilled.
    const { content } = await admin<{ content: string }>(`/apps/${APP}/policy/versions/1`);
    expect(content).toBe(read("PRIVACY.md"));
    expect(content).toContain("{{controller.name}}");
  });

  test("before approval nobody is asked, and nothing optional is offered", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(HOME);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Example shop");
    // An endpoint that needs a declaration no approved version offers fails. Before the first
    // approval that is every declaration of the route: `account`, under which the session is
    // read on every request, and `analytics`.
    const response = await page.request.post("/api/views", { data: { path: "/" } });
    expect(response.status()).toBe(503);
    expect(await response.json()).toMatchObject({
      type: expect.stringContaining("declaration_not_offered"),
      declarations: ["account", "analytics"],
    });
  });

  test("the privacy contact approves it in the admin dashboard and it comes into force", async ({
    browser,
    page,
  }) => {
    const context = await adminContext(browser);
    const dashboard = await context.newPage();
    await dashboard.goto("/admin/");
    await expect(dashboard.getByTestId("pending-count")).toHaveText("1");
    await dashboard.goto(`/admin/policy/${APP}/1`);
    await expect(dashboard.getByTestId("version-state")).toHaveText("Pending");
    await expect(dashboard.getByText("You are the privacy contact of this site.")).toBeVisible();
    // The values of the template variables are part of what is approved.
    await expect(dashboard.getByLabel("controller.name")).toHaveValue("Example Shop Ltd");
    await dashboard.getByRole("button", { name: "Approve" }).click();
    await dashboard.getByRole("alertdialog").getByRole("button", { name: "Approve" }).click();
    await expect(dashboard.getByTestId("version-state")).toHaveText("In force");
    await expect(dashboard.getByText(`by ${PRIVACY_CONTACT} on`)).toBeVisible();
    await context.close();
    expect(await versionsIn("in_force")).toEqual([1]);

    // The middleware learns of it within its cache period: from then on a visitor is asked.
    await expect(async () => {
      await page.goto("/");
      await expect(page).toHaveURL(ON_CONSENT_PAGE, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
  });
});
