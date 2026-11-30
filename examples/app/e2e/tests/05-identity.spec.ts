import { expect, test, type Page } from "@playwright/test";
import { recordsOf } from "../support/core.ts";
import {
  answerConsent,
  eventOf,
  feature,
  grantedAtCore,
  HOME,
  ON_CONSENT_PAGE,
  ON_MERGE_PAGE,
  person,
  POLICY_PATH,
  readToTheEnd,
  signIn,
  visitorOf,
} from "../support/site.ts";

/**
 * Opens the home page until it shows what `check` expects. The middleware asks core about a
 * merge and about a signed-in party's state after a response, so a later page view has it.
 */
async function homeShows(page: Page, check: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await page.goto("/");
    await check();
  }).toPass({ timeout: 30_000 });
}

/** Every optional declaration a person in Germany can allow. */
const EVERYTHING = ["analytics", "loyalty", "preferences", "recommendations"];

test.describe("signing in after an anonymous consent", () => {
  test("what the visitor allowed is carried into the account, and nobody is asked", async ({
    page,
    context,
  }) => {
    await answerConsent(page, "Allow all");
    const visitor = await visitorOf(context);
    await eventOf(visitor, "consent");

    await signIn(page, "c-1001");
    await expect(page).toHaveURL(HOME);
    await expect(page.locator("#who")).toHaveText("Signed in as c-1001.");

    // The merge is its own record for the account. It links the visitor and names the grants.
    const merged = await eventOf(person("c-1001"), "merged");
    expect(merged).toMatchObject({ subject: person("c-1001"), from: visitor });
    expect(Object.keys(merged.carried).toSorted()).toEqual(EVERYTHING);
    expect(await grantedAtCore(person("c-1001"))).toEqual(EVERYTHING);
    // Nothing earlier was rewritten: the visitor's own record is as it was.
    expect((await recordsOf(visitor)).events.map((event) => event.type)).toEqual(["consent"]);

    // The same policy version on both sides: the account has the grants, without a question.
    await homeShows(page, async () => {
      await expect(page).toHaveURL(HOME);
      await expect(feature(page, "statistics")).toHaveText("statistics: on", { timeout: 1000 });
    });
    await expect(feature(page, "themes")).toHaveText("themes: on");
    await expect(page.locator("#who")).toHaveText("Signed in as c-1001.");
    // The visitor is the account now: the visitor cookie is gone.
    expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain("consentedge");
    await page.reload();
    await expect(page).toHaveURL(HOME);
  });

  test("only what was allowed is carried: the account is asked about the rest", async ({
    page,
    context,
  }) => {
    await answerConsent(page, "Allow selected", ["preferences"]);
    const visitor = await visitorOf(context);
    await eventOf(visitor, "consent");
    await signIn(page, "c-1003");

    const merged = await eventOf(person("c-1003"), "merged");
    expect(Object.keys(merged.carried)).toEqual(["preferences"]);
    // Not having allowed something as a visitor is not a refusal of the account.
    await expect(async () => {
      await page.goto("/");
      await expect(page).toHaveURL(ON_CONSENT_PAGE, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.getByLabel("Allow: Display preferences").check();
    await page.getByLabel("Allow: Page statistics").check();
    await readToTheEnd(page);
    await page.getByRole("button", { name: "Allow selected", exact: true }).click();
    await expect(page).toHaveURL(HOME);

    // The account's own consent names the person as the one who acted.
    const consent = await eventOf(person("c-1003"), "consent");
    expect(consent).toMatchObject({
      actor: person("c-1003"),
      granted: ["analytics", "preferences"],
    });
    await expect(feature(page, "statistics")).toHaveText("statistics: on");
    await expect(feature(page, "loyalty")).toHaveText("loyalty: off");
  });

  test("a withdrawal in the account against a grant on the device is a conflict: the user is asked", async ({
    page,
    browser,
  }) => {
    // The customer allowed everything on one device, signed in, and withdrew the statistics.
    await answerConsent(page, "Allow all");
    await signIn(page, "c-1002");
    await eventOf(person("c-1002"), "merged");
    await homeShows(page, async () => {
      await expect(feature(page, "statistics")).toHaveText("statistics: on", { timeout: 1000 });
    });
    await page.goto(POLICY_PATH);
    await page
      .locator('li[data-declaration="analytics"]')
      .getByRole("button", { name: "Withdraw" })
      .click();
    await eventOf(person("c-1002"), "withdrawn");

    // On another device the same customer allows the statistics as a visitor, then signs in.
    const context = await browser.newContext();
    const other = await context.newPage();
    await answerConsent(other, "Allow selected", ["analytics"]);
    const visitor = await visitorOf(context);
    await eventOf(visitor, "consent");
    await signIn(other, "c-1002");

    // Core answers the merge with a conflict; the next page view is the merge prompt.
    await expect(async () => {
      await other.goto("/");
      await expect(other).toHaveURL(ON_MERGE_PAGE, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    const conflict = other.locator("#d-analytics");
    await expect(conflict.getByRole("heading")).toHaveText("Page statistics");
    const box = other.getByLabel("Allow: Page statistics");
    await expect(box).not.toBeChecked();
    // Until the answer nothing is carried: the withdrawal of the account stands.
    expect(await grantedAtCore(person("c-1002"))).not.toContain("analytics");

    await box.check();
    await readToTheEnd(other);
    await other.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(other).toHaveURL(HOME);

    // The confirmed answer is a new consent of the account for exactly the conflict.
    const answer = await eventOf(
      person("c-1002"),
      "consent",
      (event) => Object.keys(event.offered).join() === "analytics",
    );
    expect(answer).toMatchObject({ granted: ["analytics"], origin: "gate", version: 1 });
    expect(await grantedAtCore(person("c-1002"))).toContain("analytics");
    await homeShows(other, async () => {
      await expect(other).toHaveURL(HOME);
      await expect(feature(other, "statistics")).toHaveText("statistics: on", { timeout: 1000 });
    });
    await context.close();
  });
});

/** What the shop's back office asks: which features may be used for this customer. */
async function featuresOf(page: Page, user: string): Promise<Record<string, boolean>> {
  const response = await page.request.get(`/api/users/${user}/features`);
  expect(response.status()).toBe(200);
  return (await response.json()) as Record<string, boolean>;
}

test.describe("the consent state of a customer, by the shop's opaque ID", () => {
  test("the app answers from its own copy of the records", async ({ page }) => {
    await answerConsent(page, "Only required");
    // c-1003 allowed the statistics and the display preferences above. The app got the records
    // from core in the background.
    await expect
      .poll(() => featuresOf(page, "c-1003"), { timeout: 30_000 })
      .toEqual({ themes: true, statistics: true, suggestions: false, loyalty: false, team: false });
    // c-1001 has everything a person can allow, carried by the merge. The wish list is an
    // organisation's, and c-1001 belongs to none.
    expect(await featuresOf(page, "c-1001")).toEqual({
      themes: true,
      statistics: true,
      suggestions: true,
      loyalty: true,
      team: false,
    });
    // Nothing is known about this customer: never consented.
    expect(await featuresOf(page, "c-9999")).toEqual({
      themes: false,
      statistics: false,
      suggestions: false,
      loyalty: false,
      team: false,
    });
  });
});

test.describe("an organisation's declaration", () => {
  const item = { data: { item: "Kettle" } };

  test("a member cannot decide for the organisation; a representative can", async ({
    page,
    browser,
  }) => {
    // A member: checked against the organisation's consent, with none of their own.
    await answerConsent(page, "Only required");
    await signIn(page, "c-2001", { id: "o-77", representative: false });
    await expect(page.locator("#who")).toHaveText("Signed in as c-2001 for o-77.");
    await expect(feature(page, "team")).toHaveText("team: off");
    expect((await page.request.post("/api/team/wishlist", item)).status()).toBe(403);

    // An authorised representative is asked for the organisation and allows the wish list.
    const context = await browser.newContext();
    const representative = await context.newPage();
    await answerConsent(representative, "Only required");
    await signIn(representative, "c-2002", { id: "o-77", representative: true });
    await expect(async () => {
      await representative.goto("/");
      await expect(representative.getByLabel("Allow: Team wish list")).toBeVisible({
        timeout: 1000,
      });
    }).toPass({ timeout: 30_000 });
    await representative.getByLabel("Allow: Team wish list").check();
    await readToTheEnd(representative);
    await representative.getByRole("button", { name: "Allow selected", exact: true }).click();
    await expect(representative).toHaveURL(HOME);
    const consent = await eventOf(`org:example/o-77`, "consent");
    expect(consent).toMatchObject({ actor: person("c-2002"), granted: ["team"] });
    expect((await representative.request.post("/api/team/wishlist", item)).status()).toBe(200);
    await context.close();

    // The member is covered by the organisation's consent now.
    await expect(async () => {
      const listed = await page.request.get("/api/team/wishlist");
      expect(listed.status()).toBe(200);
      expect(await listed.json()).toEqual([{ item: "Kettle" }]);
    }).toPass({ timeout: 30_000 });
  });
});
