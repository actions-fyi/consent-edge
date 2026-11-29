import { readFileSync } from "node:fs";
import { APP, PRIVACY_CONTACT, admin } from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

test.describe("admin dashboard: records and the rest", () => {
  test("records are searched with filters and paged", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/records");
    const rows = page.getByTestId("records").locator("tbody tr");
    await expect(rows.first()).toBeVisible();
    const all = await rows.count();
    expect(all).toBeGreaterThan(5);

    await page.locator("#f-subject").fill(`person:${APP}/ada`);
    await page.getByLabel("Type").selectOption("withdrawn");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Consent withdrawn");
    await expect(rows.first()).toContainText(`${APP}/newsletter`);
    await shot(page, "admin-records");

    // Pages follow the log's cursor.
    await page.route("**/admin/api/events*", async (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("limit", "3");
      await route.continue({ url: url.toString() });
    });
    await page.locator("#f-subject").fill("");
    await page.getByLabel("Type").selectOption("");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(rows).toHaveCount(3);
    const first = await rows.first().locator("td").first().textContent();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 2")).toBeVisible();
    await expect(rows.first().locator("td").first()).not.toHaveText(first ?? "");
    await page.getByRole("button", { name: "Previous page" }).click();
    await expect(rows.first().locator("td").first()).toHaveText(first ?? "");
    await expect(page.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await context.close();
  });

  test("a subject's records are downloaded as a file", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/records");
    await page.locator("#x-subject").fill(`person:${APP}/ada`);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download export" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("consentedge-records.json");
    const exported = JSON.parse(readFileSync(await file.path(), "utf8")) as {
      subject: string;
      events: unknown[];
      grants: { purpose: string; state: string }[];
    };
    expect(exported.subject).toBe(`person:${APP}/ada`);
    expect(exported.events.length).toBeGreaterThanOrEqual(2);
    expect(exported.grants).toEqual([
      expect.objectContaining({ purpose: `${APP}/newsletter`, state: "withdrawn" }),
    ]);
    await context.close();
  });

  test("apps are registered and their trust rules edited", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/apps");
    await expect(page.getByRole("rowheader", { name: APP })).toBeVisible();
    await shot(page, "admin-apps");
    await page.getByRole("link", { name: "Register an app" }).click();
    await page.getByLabel("App ID").fill("blog");
    await page.getByLabel("Key set URL").fill("https://blog.example/.well-known/jwks.json");
    await page.getByRole("button", { name: "Add a rule" }).click();
    await page.getByLabel("Repository").fill("acme/blog");
    await shot(page, "admin-app-edit");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("rowheader", { name: "blog" })).toBeVisible();

    await page.getByRole("link", { name: "Edit app blog" }).click();
    await expect(page.getByLabel("App ID")).toHaveAttribute("readonly", "");
    await page.getByLabel("Ref").fill("refs/heads/release");
    await page.getByLabel("Endpoint base URL").fill("https://blog.example/consent");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("rowheader", { name: "blog" })).toBeVisible();
    const { apps } = await admin<{
      apps: { id: string; baseUrl: string; ciTrust: { repository: string; ref: string }[] }[];
    }>("/apps");
    const blog = apps.find((app) => app.id === "blog");
    expect(blog?.baseUrl).toBe("https://blog.example/consent");
    expect(blog?.ciTrust).toEqual([{ repository: "acme/blog", ref: "refs/heads/release" }]);

    // An address that is not https is refused by core, and the form says so.
    await page.getByRole("link", { name: "Edit app blog" }).click();
    await page.getByLabel("Key set URL").fill("http://blog.example/keys");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toContainText("The input was not accepted.");

    await page.getByRole("button", { name: "Remove app" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove app" }).click();
    await expect(page.getByRole("rowheader", { name: "blog" })).toHaveCount(0);
    await context.close();
  });

  test("purposes are enabled for the deployment", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/purposes");
    const analytics = page.getByRole("switch", {
      name: `Purpose ${APP}/product-analytics enabled`,
    });
    await expect(analytics).not.toBeChecked();
    await expect(
      page.getByRole("switch", { name: `Purpose ${APP}/account enabled` }),
    ).toBeChecked();
    await shot(page, "admin-purposes");
    await analytics.click();
    await expect(analytics).toBeChecked();
    const { purposes } = await admin<{ purposes: { purpose: string; enabled: boolean }[] }>(
      "/purposes",
    );
    expect(purposes.find((p) => p.purpose === `${APP}/product-analytics`)?.enabled).toBe(true);
    await context.close();
  });

  test("a deployer section becomes pending policy versions", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/sections");
    await page.getByRole("link", { name: "New section" }).click();
    await page
      .getByLabel("Text", { exact: true })
      .fill(
        "## Who is responsible\n\n{{controller.name}}, {{controller.address}}. Write to {{controller.email}} with any question about your data.",
      );
    await page.getByLabel("Position").selectOption("before");
    await expect(page.getByRole("heading", { name: "Who is responsible" })).toBeVisible();
    await shot(page, "admin-section-edit");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("link", { name: "Who is responsible" })).toBeVisible();
    await expect(page.getByRole("table")).toContainText("controller.name");

    await page.getByLabel("App").selectOption(APP);
    await page.getByLabel("Tier").selectOption("additive");
    await shot(page, "admin-sections");
    await page.getByRole("button", { name: "Create pending versions" }).click();
    await expect(page.getByText(/Pending versions created: \d+\./)).toBeVisible();

    // The new version shows the section with the controller's details filled in.
    await page.getByRole("link", { name: "Review policy versions" }).click();
    await page
      .getByRole("row", { name: /Privacy notice.*en · EU/ })
      .getByRole("link", { name: "Privacy notice" })
      .click();
    const added = page.locator('[data-kind="added"]');
    await expect(added).toContainText("Acme Shop GmbH, Beispielstraße 1, 10115 Berlin");
    await expect(page.getByText("The declarations did not change")).toBeVisible();
    await shot(page, "admin-policy-version-deployer-section");
    await context.close();
  });

  test("the record of processing activities comes from the declarations", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/processing");
    await expect(page.getByText("Acme Shop GmbH")).toBeVisible();
    const row = page.getByRole("row", { name: new RegExp(`${APP}/newsletter`) });
    await expect(row).toContainText("Consent");
    await expect(row).toContainText("mailer.example, crm.example");
    await expect(row).toContainText("2 years");
    await expect(page.getByRole("row", { name: new RegExp(`${APP}/invoices`) })).toContainText(
      "Legal obligation",
    );
    await shot(page, "admin-processing-record");
    await context.close();
  });

  test("the log chain is verified", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/log");
    await expect(page.getByTestId("log-status")).toContainText("The chain is intact.");
    const { head } = await admin<{ head: { seq: number; hash: string } }>("/log/verify");
    await expect(page.getByTestId("log-status")).toContainText(`Entries verified: ${head.seq}.`);
    await expect(page.getByText(head.hash)).toBeVisible();
    await shot(page, "admin-log");
    await page.goto("/admin/");
    await expect(page.getByText("Intact")).toBeVisible();
    await shot(page, "admin-overview");
    await context.close();
  });
});
