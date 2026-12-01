import { expect, test, type Browser, type Page } from "@playwright/test";
import { holdingsOf, rowsOf } from "../support/app.ts";
import { recordsOf, requestsOf, tasksOf } from "../support/core.ts";
import {
  adminContext,
  answerConsent,
  answerZoneConsent,
  eventOf,
  HOME,
  person,
  POLICY_PATH,
  signIn,
} from "../support/site.ts";

/** What PRIVACY.md says about the two recipients of the order updates. */
const MAILER = "mail.example.net";
const PARCELS = "parcels.example.net";
const INSTRUCTIONS =
  "Remove the customer from the list for order updates at the mailer. The reference is the customer number.";
const GUIDANCE = "Sign in at the parcel service and delete your delivery profile there.";
const GUIDANCE_LINK = "https://parcels.example.net/privacy";

/**
 * A customer who allowed the order updates in the account area, placed an order and switched
 * the updates on: the customer number went to the mailer and to the parcel service.
 */
async function customerWithUpdates(page: Page, user: string): Promise<void> {
  await answerConsent(page, "Only required");
  await signIn(page, user);
  await expect(page).toHaveURL(HOME);
  await eventOf(person(user), "merged");
  await answerZoneConsent(page, "Allow selected", ["order-updates"]);
  expect(
    (await page.request.post("/account/api/orders", { data: { item: "Cups" } })).status(),
  ).toBe(200);
  expect((await page.request.post("/account/api/updates")).status()).toBe(200);
}

/** The guidance panel of the middleware's policy page: what is left for the user to do. */
async function expectGuidance(page: Page): Promise<void> {
  const guidance = page.locator("#guidance");
  const entry = guidance.locator(`li[data-guidance="order-updates"][data-target="${PARCELS}"]`);
  await expect(entry).toContainText(GUIDANCE);
  await expect(entry.getByRole("link")).toHaveAttribute("href", GUIDANCE_LINK);
  // The step of the privacy contact is not the user's: it is not shown here.
  await expect(guidance).not.toContainText(INSTRUCTIONS);
}

/** The privacy contact marks the one open task of a customer done in the admin dashboard. */
async function markDone(browser: Browser, user: string): Promise<void> {
  const context = await adminContext(browser);
  const dashboard = await context.newPage();
  await dashboard.goto("/admin/tasks");
  await expect(dashboard.getByRole("heading", { name: "Deletion tasks", level: 1 })).toBeVisible();
  const row = dashboard.getByTestId("tasks").locator("tbody tr", { hasText: person(user) });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(MAILER);
  await expect(row.getByTestId("task-ref")).toHaveText(user);
  await expect(row.getByTestId("task-instructions")).toHaveText(INSTRUCTIONS);
  await row.getByRole("button", { name: "Mark as done" }).click();
  await dashboard.getByRole("alertdialog").getByRole("button", { name: "Mark as done" }).click();
  await expect(row).toHaveCount(0);
  await context.close();
}

test.describe("where the data went, and how it is deleted there", () => {
  test("a withdrawal leaves a task for the privacy contact and guidance for the user", async ({
    page,
    browser,
  }) => {
    const user = "c-4101";
    await customerWithUpdates(page, user);
    // The app kept where the labelled data went: the store with the row key, and each
    // recipient with the reference the app gave. Never the value.
    const mailer = `order-updates ${MAILER} ${user}`;
    const parcels = `order-updates ${PARCELS} ${user}`;
    const before = holdingsOf(user);
    expect(before).toContain(mailer);
    expect(before).toContain(parcels);
    expect(before).toContain(`orders d1:DB.orders ${user}`);

    await page.goto(POLICY_PATH);
    const row = page.locator('li[data-declaration="order-updates"]');
    await expect(row).toHaveAttribute("data-choice", "granted");
    await row.getByRole("button", { name: "Withdraw" }).click();
    // The page that follows tells the user what only they can do.
    await expect(page).toHaveURL(new RegExp(`${POLICY_PATH}\\?withdrawn=order-updates$`));
    await expect(row).toHaveAttribute("data-choice", "withdrawn");
    await expectGuidance(page);

    // The app cannot delete at the mailer. Core gets a task for the privacy contact, with the
    // reference and the instructions of PRIVACY.md. Nothing is made for the parcel service.
    await expect
      .poll(async () => (await tasksOf(person(user))).length, { timeout: 45_000 })
      .toBe(1);
    const [task] = await tasksOf(person(user));
    expect(task).toMatchObject({
      status: "open",
      task: {
        declaration: "order-updates",
        target: { kind: "host", name: MAILER },
        ref: user,
        instructions: INSTRUCTIONS,
        cause: "withdrawal",
      },
    });
    // Until the step is done the app still says that the mailer has the data.
    expect(holdingsOf(user)).toContain(mailer);

    await markDone(browser, user);
    expect((await tasksOf(person(user)))[0]).toMatchObject({ status: "done" });
    // Core tells the app, and the holding at the mailer goes. What the user deletes
    // themselves stays on the list: the app cannot know that it is gone. The order is data of
    // another declaration and stays.
    await expect.poll(() => holdingsOf(user).includes(mailer), { timeout: 45_000 }).toBe(false);
    expect(holdingsOf(user)).toContain(parcels);
    expect(rowsOf("orders", user)).toBe(1);
  });

  test("an erasure is complete only when the privacy contact has done its deletion task", async ({
    page,
    browser,
  }) => {
    const user = "c-4102";
    await customerWithUpdates(page, user);
    expect(rowsOf("orders", user)).toBe(1);
    // The link of the account page opens core's privacy portal for this customer.
    await page.goto("/account");
    const portal = await page.locator("#portal").getAttribute("href");
    if (portal === null) throw new Error("The account page has no link to the portal");

    await page.goto(POLICY_PATH);
    await page.getByText("Request erasure").click();
    await page.getByRole("button", { name: "Erase everything" }).click();
    await expect(page.getByText("Your request was recorded.")).toBeVisible();
    await expectGuidance(page);
    const filed = await eventOf(person(user), "request_erasure");

    // The app deletes what it controls, sends the task for the mailer, and reports that its
    // part is done. Core keeps the request open: one task is.
    await expect
      .poll(() => [rowsOf("orders", user), rowsOf("sessions", user)], { timeout: 45_000 })
      .toEqual([0, 0]);
    await expect
      .poll(
        async () => {
          const request = (await requestsOf(person(user))).find(({ id }) => id === filed.request);
          return [request?.reportedStatus, request?.status, request?.tasks];
        },
        { timeout: 45_000 },
      )
      .toEqual(["completed", "in_progress", { total: 1, open: 1 }]);
    expect((await tasksOf(person(user)))[0]).toMatchObject({
      status: "open",
      task: { target: { name: MAILER }, ref: user, cause: "erasure", request: filed.request },
    });
    const { events } = await recordsOf(person(user));
    expect(events.map((event) => event.type)).not.toContain("request_completed");

    // The user sees in the privacy portal that the request waits, and what is theirs to do.
    await page.goto(portal);
    await page.getByRole("link", { name: "Your data", exact: true }).click();
    const item = page.getByTestId("requests").getByRole("listitem").first();
    await expect(item.getByTestId("request-tasks")).toContainText(
      "Manual deletion steps still open: 1",
    );
    await expect(item.getByTestId("deletion-guidance")).toContainText(GUIDANCE);

    // The privacy contact deletes at the mailer and marks the task done. Only then is the
    // erasure complete.
    await markDone(browser, user);
    const completed = await eventOf(person(user), "request_completed");
    expect(completed).toMatchObject({ request: filed.request });
    expect((await requestsOf(person(user)))[0]).toMatchObject({
      status: "completed",
      tasks: { total: 1, open: 0 },
    });
  });
});
