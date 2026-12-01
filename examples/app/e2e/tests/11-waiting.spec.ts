import { expect, test, type Page } from "@playwright/test";
import { heldAtGate } from "../support/app.ts";
import { recordsOf, setCore, waitingAtGate } from "../support/core.ts";
import {
  ACCOUNT,
  adminContext,
  answerConsent,
  answerZoneConsent,
  eventOf,
  feature,
  HOME,
  person,
  signIn,
} from "../support/site.ts";

/** Longer than the middleware keeps a state of core before it asks core again. */
const PAST_THE_CACHE_MS = 3000;

/** The order updates run for the customer: the choice made on the consent page is in effect. */
async function expectInEffect(page: Page): Promise<void> {
  const response = await page.request.post("/account/api/updates");
  expect(response.status()).toBe(200);
  await page.goto("/account");
  await expect(page).toHaveURL(ACCOUNT);
}

const allowsUpdates = async (subject: string): Promise<boolean> =>
  (await recordsOf(subject)).events.some(
    (event) => event.type === "consent" && event.granted.includes("order-updates"),
  );

test.describe("a consent given while core cannot be reached", () => {
  test.afterEach(async () => {
    await setCore("up");
  });

  test("is held by the middleware, stays in effect, and is delivered once core is back", async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    const user = "c-5001";
    // A signed-in customer: the middleware has the account's state from core, not from a cookie.
    await answerConsent(page, "Allow all");
    await signIn(page, user);
    await expect(page).toHaveURL(HOME);
    await eventOf(person(user), "merged");
    await expect(async () => {
      await page.goto("/");
      await expect(page).toHaveURL(HOME);
      await expect(feature(page, "statistics")).toHaveText("statistics: on", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    expect(heldAtGate()).toBe(0);

    // Core goes away. The site keeps working from what the middleware has: the customer
    // enters the account area, is asked, and allows the order updates.
    await setCore("down");
    await answerZoneConsent(page, "Allow selected", ["order-updates"]);
    await expectInEffect(page);

    // The record cannot be delivered. After its retries the middleware keeps it in durable
    // storage; its scheduled run offers it to core in vain. The choice stays in effect.
    await expect
      .poll(() => heldAtGate(), { message: "the middleware holds the record", timeout: 90_000 })
      .toBeGreaterThan(0);
    await page.waitForTimeout(PAST_THE_CACHE_MS);
    await expectInEffect(page);

    // Core answers again, but takes no records yet. Its state of the account does not have
    // the consent. The middleware knows that its own record still waits: the choice stays.
    await setCore("no-records");
    for (let turn = 0; turn < 3; turn += 1) {
      await page.waitForTimeout(PAST_THE_CACHE_MS);
      await expectInEffect(page);
    }
    expect(await allowsUpdates(person(user))).toBe(false);
    expect(heldAtGate()).toBeGreaterThan(0);

    // The middleware told core how many records wait and since when. The privacy contact
    // sees it on the overview of the admin dashboard.
    await expect
      .poll(async () => (await waitingAtGate())?.waiting ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const report = await waitingAtGate();
    expect(Date.parse(report?.since ?? "")).toBeLessThan(Date.now());
    const context = await adminContext(browser);
    const dashboard = await context.newPage();
    await dashboard.goto("/admin/");
    const waiting = dashboard.getByTestId("waiting");
    await expect(waiting.getByTestId("waiting-count")).toHaveText(String(report?.waiting));
    await expect(waiting.getByTestId("waiting-since")).toBeVisible();
    await expect(waiting.locator("tbody tr", { hasText: "example" })).toContainText(
      String(report?.waiting),
    );

    // Core is back. The next scheduled run of the middleware delivers the record, with its
    // proof, and nothing waits any more.
    await setCore("up");
    const delivered = await eventOf(person(user), "consent", (event) =>
      event.granted.includes("order-updates"),
    );
    expect(delivered).toMatchObject({ origin: "gate", actor: person(user) });
    expect(delivered.proof).toBeTruthy();
    await expect.poll(() => heldAtGate(), { timeout: 30_000 }).toBe(0);
    await expect
      .poll(async () => await waitingAtGate(), { timeout: 30_000 })
      .toMatchObject({ waiting: 0, since: null });
    await dashboard.reload();
    await expect(waiting.getByTestId("waiting-count")).toHaveText("0");
    await context.close();

    // And the choice is in effect as before, now from core's own state.
    const { state } = await recordsOf(person(user));
    expect(state.grants["order-updates"]).toMatchObject({ state: "granted" });
    await page.waitForTimeout(PAST_THE_CACHE_MS);
    await expectInEffect(page);
  });
});
