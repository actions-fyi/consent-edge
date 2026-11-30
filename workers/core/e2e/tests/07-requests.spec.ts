import {
  PRIVACY_CONTACT,
  baseline,
  completeAtApp,
  privacyCentreLink,
  user,
} from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

interface Requests {
  requests: {
    id: string;
    kind: string;
    status: string;
    deadline: string;
    declaration: string | null;
  }[];
}

test.describe("requests", () => {
  test.beforeAll(async () => {
    await baseline();
  });

  test("a user files an export request and follows its status", async ({ page }) => {
    await page.goto(await privacyCentreLink("linus"));
    await page.getByRole("link", { name: "Your data" }).click();
    await expect(page.getByRole("heading", { name: "Your data", level: 1 })).toBeVisible();
    await expect(page.getByText("You have not filed any requests.")).toBeVisible();

    await page.getByRole("button", { name: "Request an export" }).click();
    await expect(page.getByTestId("request-filed")).toContainText("Your request is filed.");
    const item = page.getByTestId("requests").getByRole("listitem");
    await expect(item).toHaveCount(1);
    await expect(item).toContainText("Export of data");
    await expect(item).toContainText("To be answered by");
    await shot(page, "portal-requests");

    // Core recorded it with a deadline one month ahead, and handed it to the app.
    const { requests } = await user<Requests>("linus", "/requests");
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.kind).toBe("export");
    const days = (Date.parse(request?.deadline ?? "") - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(27);
    expect(days).toBeLessThan(32);
    await expect
      .poll(async () => (await user<Requests>("linus", "/requests")).requests[0]?.status, {
        timeout: 20_000,
      })
      .toBe("in_progress");

    // A second request of the same kind is not opened while the first one is.
    await page.getByRole("button", { name: "Request an export" }).click();
    await expect(page.getByRole("alert")).toContainText("A request of this kind is already open.");

    // When the app has finished, the download appears.
    await completeAtApp(request?.id ?? "", "export");
    await page.getByRole("link", { name: "History" }).click();
    await expect(page.getByRole("row", { name: /Export requested/ })).toBeVisible();
    await shot(page, "portal-history");
    await page.getByRole("link", { name: "Your data" }).click();
    await expect(item).toContainText("Completed");
    await expect(item.getByRole("link", { name: "Download your data" })).toHaveAttribute(
      "href",
      /\/downloads\/.+\.zip$/,
    );
  });

  test("erasure asks before it is filed", async ({ page }) => {
    await page.goto(await privacyCentreLink("linus", { path: "/requests" }));
    await page.getByRole("button", { name: "Request erasure" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Erasure cannot be undone");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(
      (await user<Requests>("linus", "/requests")).requests.filter((r) => r.kind === "erasure"),
    ).toEqual([]);

    await page.getByRole("button", { name: "Request erasure" }).click();
    await dialog.getByRole("button", { name: "Request erasure" }).click();
    await expect(page.getByTestId("requests").getByRole("listitem")).toHaveCount(2);
  });

  test("the data of one declaration can be erased on its own", async ({ page }) => {
    await page.goto(await privacyCentreLink("linus"));
    const card = page.locator('[data-declaration="newsletter"]');
    await card.getByRole("button", { name: "Erase the data of this part" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("for this part alone");
    await dialog.getByRole("button", { name: "Erase the data of this part" }).click();
    await expect(card.getByRole("status")).toContainText("Your request is filed.");
    const { requests } = await user<Requests>("linus", "/requests");
    expect(requests.filter((request) => request.declaration === "newsletter")).toHaveLength(1);
  });

  test("the admin dashboard lists requests with their deadlines", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/requests");
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("Erasure of data");
    await expect(rows.first()).toContainText("days left");
    await expect(page.locator("tbody tr", { hasText: "newsletter" })).toHaveCount(1);
    await expect(page.getByTestId("overdue-banner")).toHaveCount(0);
    await page.getByLabel("Show").selectOption("all");
    await expect(rows).toHaveCount(3);
    await shot(page, "admin-requests");
    await context.close();
  });

  test("an overdue request is marked in words and comes with a warning", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    // Core's clock cannot be moved from here, so this one test changes what the page receives:
    // the deadline lies ten and a half days back. It checks the rendering only; that core
    // reports `overdue` correctly is tested with the Worker.
    await page.route("**/admin/api/requests*", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { requests: Record<string, unknown>[] };
      const requests = body.requests.map((request) =>
        Object.assign(request, {
          deadline: new Date(Date.now() - 10.5 * 86_400_000).toISOString(),
          overdue: true,
        }),
      );
      await route.fulfill({ response, json: { requests, overdue: requests.length } });
    });
    await page.goto("/admin/requests");
    await expect(page.getByTestId("overdue-banner")).toContainText(
      "Requests past their one-month deadline: 2.",
    );
    const row = page.locator("tbody tr").first();
    await expect(row).toHaveAttribute("data-overdue", "true");
    await expect(row).toContainText("Overdue by 10 days");
    await shot(page, "admin-requests-overdue");
    await context.close();
  });
});
