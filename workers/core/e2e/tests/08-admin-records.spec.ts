import { readFileSync } from "node:fs";
import { APP, PRIVACY_CONTACT, admin, baseline, recordConsent, user } from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

const EVE = `person:${APP}/eve`;

test.describe("admin dashboard: records and the rest", () => {
  test.beforeAll(async () => {
    await baseline();
    await recordConsent(EVE, ["newsletter", "product-analytics"]);
    await user("eve", "/withdrawals", { body: { declarations: ["newsletter"] } });
    await recordConsent("device:e2eVisitor01", []);
  });

  test("records are searched with filters and paged", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/records");
    const rows = page.getByTestId("records").locator("tbody tr");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThanOrEqual(3);

    await page.locator("#f-subject").fill(EVE);
    await page.getByLabel("Type").selectOption("withdrawn");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Withdrawal");
    await expect(rows.first()).toContainText("−newsletter");
    // A withdrawal has no proof of consent: it is not a consent.
    await expect(rows.first().getByRole("link")).toHaveCount(0);

    await page.getByLabel("Type").selectOption("");
    await page.getByLabel("Declaration").fill("product-analytics");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("+product-analytics");
    await shot(page, "admin-records");

    // Pages follow the log's cursor.
    await page.route("**/admin/api/events*", async (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("limit", "2");
      await route.continue({ url: url.toString() });
    });
    await page.locator("#f-subject").fill("");
    await page.getByLabel("Declaration").fill("");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(rows).toHaveCount(2);
    const first = await rows.first().locator("td").first().textContent();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 2")).toBeVisible();
    await expect(rows.first().locator("td").first()).not.toHaveText(first ?? "");
    await page.getByRole("button", { name: "Previous page" }).click();
    await expect(rows.first().locator("td").first()).toHaveText(first ?? "");
    await expect(page.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await context.close();
  });

  test("a party's records are downloaded as a file", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/records");
    await page.locator("#x-subject").fill(EVE);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download export" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("consentedge-records.json");
    const exported = JSON.parse(readFileSync(await file.path(), "utf8")) as {
      subject: string;
      events: { type: string }[];
      proofs: string[];
      state: { grants: Record<string, { state: string }> };
    };
    expect(exported.subject).toBe(EVE);
    expect(exported.events.map((event) => event.type)).toEqual(["consent", "withdrawn"]);
    expect(exported.proofs).toHaveLength(1);
    expect(exported.state.grants["newsletter"]?.state).toBe("withdrawn");
    expect(exported.state.grants["product-analytics"]?.state).toBe("granted");
    // The records name the party by its opaque ID and nothing else about the client.
    expect(JSON.stringify(exported)).not.toMatch(/user.?agent|ip.?address/i);
    await context.close();
  });

  test("the processing record follows from the declarations in force", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/processing");
    await expect(page.getByText("Acme Shop GmbH")).toBeVisible();
    const table = page.getByTestId("ropa");
    const newsletter = table.getByRole("row", { name: new RegExp(`${APP}/newsletter`) });
    await expect(newsletter).toContainText("Runs only with consent");
    await expect(newsletter).toContainText("mailer.example");
    await expect(newsletter).toContainText("2 years");
    await expect(newsletter).toContainText("contact.email: share, use");
    const account = table.getByRole("row", { name: new RegExp(`${APP}/account`) });
    await expect(account).toContainText("Required");
    await expect(account).toContainText("session");
    await expect(
      table.getByRole("row", { name: new RegExp(`${APP}/product-analytics`) }),
    ).toContainText("*.analytics.example");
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
