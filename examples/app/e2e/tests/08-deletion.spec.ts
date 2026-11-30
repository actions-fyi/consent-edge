import { expect, test, type Page } from "@playwright/test";
import { rowsOf } from "../support/app.ts";
import {
  answerConsent,
  eventOf,
  feature,
  grantedAtCore,
  HOME,
  person,
  POLICY_PATH,
  signIn,
} from "../support/site.ts";

/**
 * A visitor allows everything and signs in; the account then has the grants. The middleware
 * learns of the merge after a response, so the home page is opened until it shows them.
 */
async function signedInWithEverything(page: Page, user: string): Promise<void> {
  await answerConsent(page, "Allow all");
  await signIn(page, user);
  await expect(page).toHaveURL(HOME);
  await eventOf(person(user), "merged");
  await expect(async () => {
    await page.goto("/");
    await expect(page).toHaveURL(HOME);
    await expect(feature(page, "statistics")).toHaveText("statistics: on", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

/**
 * The customer opens a page and joins the loyalty programme: labelled rows in both tables. The
 * statistics script of the home page reports page views too, so there may be more than one.
 */
async function leaveData(page: Page, user: string): Promise<void> {
  const view = await page.request.post("/api/views", { data: { path: "/shoes" } });
  expect(view.status()).toBe(200);
  const joined = await page.request.post("/api/loyalty");
  expect(joined.status()).toBe(200);
  expect(rowsOf("page_views", user)).toBeGreaterThan(0);
  expect(rowsOf("loyalty_members", user)).toBe(1);
}

test.describe("the app deletes labelled data by itself", () => {
  test("a withdrawal on the site removes the rows of the declaration from the app's database", async ({
    page,
  }) => {
    const user = "c-3001";
    await signedInWithEverything(page, user);
    await leaveData(page, user);

    await page.goto(POLICY_PATH);
    const row = page.locator('li[data-declaration="analytics"]');
    await expect(row).toHaveAttribute("data-choice", "granted");
    await row.getByRole("button", { name: "Withdraw" }).click();
    await expect(row).toHaveAttribute("data-choice", "withdrawn");

    // The middleware hands the record to core, core tells the app, and the SDK deletes what the
    // declaration labels. The shop has no code for this.
    const withdrawal = await eventOf(person(user), "withdrawn");
    expect(withdrawal).toMatchObject({ origin: "gate", declarations: ["analytics"] });
    await expect
      .poll(() => rowsOf("page_views", user), {
        message: "the page views of the customer are deleted",
        timeout: 30_000,
      })
      .toBe(0);
    // What other declarations label stays: the loyalty membership and the session.
    expect(rowsOf("loyalty_members", user)).toBe(1);
    expect(rowsOf("sessions", user)).toBe(1);
    expect(await grantedAtCore(person(user))).toEqual([
      "loyalty",
      "preferences",
      "recommendations",
    ]);
  });

  test("an erasure request on the site removes everything the app holds about the customer", async ({
    page,
  }) => {
    const user = "c-3002";
    await signedInWithEverything(page, user);
    await leaveData(page, user);
    expect(rowsOf("sessions", user)).toBe(1);

    await page.goto(POLICY_PATH);
    await page.getByText("Request erasure").click();
    await page.getByRole("button", { name: "Erase everything" }).click();
    await expect(page.getByText("Your request was recorded.")).toBeVisible();

    // The request is the middleware's record; core follows it and hands it to the app.
    const request = await eventOf(person(user), "request_erasure");
    expect(request).toMatchObject({ origin: "gate" });
    await expect
      .poll(
        () => [
          rowsOf("page_views", user),
          rowsOf("loyalty_members", user),
          rowsOf("sessions", user),
        ],
        { message: "every labelled row of the customer is deleted", timeout: 45_000 },
      )
      .toEqual([0, 0, 0]);
    // The app reports that it is done, and from then on the party's earlier answers no longer
    // count.
    const completed = await eventOf(person(user), "request_completed");
    expect(completed).toMatchObject({ request: request.request });
    await expect.poll(() => grantedAtCore(person(user)), { timeout: 20_000 }).toEqual([]);
  });
});
