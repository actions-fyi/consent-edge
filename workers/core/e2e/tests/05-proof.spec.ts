import { APP, PRIVACY_CONTACT, baseline, recordConsent } from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

const ADA = `person:${APP}/ada`;

test.describe("admin dashboard: proof of consent", () => {
  let record = "";

  test.beforeAll(async () => {
    await baseline();
    // The middleware recorded Ada's choice on the consent page: the newsletter, not analytics.
    record = await recordConsent(ADA, ["newsletter"]);
  });

  test("a consent record leads to its proof", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/records");
    await page.locator("#f-subject").fill(ADA);
    await page.getByLabel("Type").selectOption("consent");
    await page.getByRole("button", { name: "Search" }).click();
    const rows = page.getByTestId("records").locator("tbody tr");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Consent");
    await expect(rows).toContainText("+newsletter");
    await expect(rows).toContainText("−product-analytics");
    await expect(rows).toContainText("Middleware");
    await rows.getByRole("link", { name: /Proof of consent/ }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/records/${APP}/sha256`));
    await expect(page.getByRole("heading", { name: "Proof of consent", level: 1 })).toBeVisible();
    await context.close();
  });

  test("the proof shows the button, its text, the landing point and the proof of read", async ({
    browser,
  }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/records/${APP}/${encodeURIComponent(record)}`);

    // Core verified the stored proof again, and the middleware's signature over the record.
    await expect(page.getByTestId("proof-verification")).toContainText("The proof verifies");
    await expect(page.getByTestId("proof-receipt")).toContainText("Signature valid");
    await expect(page.getByTestId("proof-receipt")).toContainText(
      "signed by the middleware of the site",
    );
    await expect(page.getByTestId("proof-granted")).toHaveText("newsletter");
    await expect(page.getByText(ADA)).toBeVisible();

    await expect(page.getByTestId("proof-button-text")).toHaveText("“Allow selected”");
    await expect(page.getByTestId("proof-boundaries")).toHaveText("x 280 to 440, y 890 to 930");
    await expect(page.getByTestId("proof-landing")).toContainText("x 312, y 905");
    await expect(page.getByTestId("proof-landing")).toContainText("within the button");
    await expect(page.getByTestId("proof-read-verdict")).toHaveText(
      "The end of the policy was reached",
    );
    await expect(page.getByText("1320 px")).toBeVisible();
    await expect(page.getByTestId("proof-samples")).toContainText("4 in all: pointer moves 1");

    // The replay is drawn to scale: the button within its boundaries, with its text, and the
    // point where the press landed inside it.
    const replay = page.getByTestId("proof-replay");
    const button = replay.getByTestId("replay-button");
    await expect(button).toHaveAttribute("x", "280");
    await expect(button).toHaveAttribute("y", "890");
    await expect(button).toHaveAttribute("width", "160");
    await expect(button).toHaveAttribute("height", "40");
    await expect(replay.locator(".replay-button-text")).toHaveText("Allow selected");
    const landing = replay.getByTestId("replay-landing");
    await expect(landing).toHaveAttribute("cx", "312");
    await expect(landing).toHaveAttribute("cy", "905");
    const box = await button.boundingBox();
    const dot = await landing.boundingBox();
    if (!box || !dot) throw new Error("The replay is not drawn");
    const centre = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
    expect(centre.x).toBeGreaterThan(box.x);
    expect(centre.x).toBeLessThan(box.x + box.width);
    expect(centre.y).toBeGreaterThan(box.y);
    expect(centre.y).toBeLessThan(box.y + box.height);
    await expect(replay.getByTestId("replay-clock")).toHaveText("0.9 s of 0.9 s");
    await shot(page, "admin-proof");

    // Going back in the recording: before the press there is no landing point yet.
    const time = replay.getByRole("slider");
    await time.fill("500");
    await expect(replay.getByTestId("replay-clock")).toHaveText("0.5 s of 0.9 s");
    await expect(landing).toHaveCount(0);
    await expect(replay.getByText("Samples 1 of 4. Scrolled to 600 px.")).toBeVisible();
    await expect(replay.locator(".replay-viewport")).toHaveAttribute("y", "600");
    await time.fill("0");
    await expect(replay.locator(".replay-viewport")).toHaveAttribute("y", "0");

    // Playing runs it to its end, the press.
    await replay.getByRole("button", { name: "Play" }).click();
    await expect(replay.getByTestId("replay-clock")).toHaveText("0.9 s of 0.9 s");
    await expect(landing).toBeVisible();
    await expect(replay.getByRole("button", { name: "Play" })).toBeVisible();

    await page.getByText("Every sample").click();
    const trace = page.getByTestId("proof-trace").locator("tbody tr");
    await expect(trace).toHaveCount(4);
    await expect(trace.first()).toContainText("Scrolled");
    await expect(trace.last()).toContainText("Pointer up");
    await expect(trace.last()).toContainText("312, 905");
    await context.close();
  });

  test("a record without a stored proof is not found", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/records/${APP}/sha256%3A${"0".repeat(64)}`);
    await expect(page.getByRole("alert")).toContainText("Not found.");
    await context.close();
  });
});
