import { expect, test } from "@playwright/test";
import {
  ACCOUNT,
  answerConsent,
  answerZoneConsent,
  boxes,
  eventOf,
  HOME,
  ON_CONSENT_PAGE,
  ON_ZONE_CONSENT_PAGE,
  person,
  readToTheEnd,
  signIn,
  visitorOf,
} from "../support/site.ts";

/** The declarations that are active in the account area only. */
const ZONE = ["order-updates", "orders"];
const ORDER = { data: { item: "Teapot" } };

test.describe("the account area is a zone with declarations of its own", () => {
  test("entering the zone asks for its declarations only; the required one has no box and is shown once", async ({
    page,
    context,
  }) => {
    // The first visit, on the home page: the zone's declarations are not asked for.
    await page.goto("/");
    await expect(page).toHaveURL(ON_CONSENT_PAGE);
    await expect(page.locator('input[name="declaration"][value="analytics"]')).toHaveCount(1);
    await expect(page.locator('input[name="declaration"][value="order-updates"]')).toHaveCount(0);
    await readToTheEnd(page);
    await page.getByRole("button", { name: "Only required", exact: true }).click();
    await expect(page).toHaveURL(HOME);
    const visitor = await visitorOf(context);
    const first = await eventOf(visitor, "consent");
    expect(first.presented).not.toContain("orders");
    expect(first.presented).not.toContain("order-updates");

    // An API request in the zone before the answer is rejected: `orders` is required there
    // and was not presented yet.
    const early = await page.request.post("/account/api/orders", ORDER);
    expect(early.status()).toBe(403);
    expect(await early.json()).toMatchObject({
      type: expect.stringContaining("consent_required"),
      declarations: ["orders"],
    });

    // Entering the zone is the consent page, for the zone's declarations only.
    await page.goto("/account");
    await expect(page).toHaveURL(ON_ZONE_CONSENT_PAGE);
    await expect(boxes(page)).toHaveCount(1);
    await expect(page.getByLabel("Allow: Order updates")).not.toBeChecked();
    // The required declaration is shown without a box.
    await expect(page.locator("#d-orders").getByRole("heading")).toHaveText("Your orders");
    await expect(page.locator("#d-orders input")).toHaveCount(0);
    // What was answered on the home page is not shown again.
    await expect(page.locator("#d-analytics")).toHaveCount(0);
    await expect(page.locator("#d-preferences")).toHaveCount(0);

    // The party proceeds with any of the buttons.
    await readToTheEnd(page);
    await page.getByRole("button", { name: "Only required", exact: true }).click();
    await expect(page).toHaveURL(ACCOUNT);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your account");

    // The record says what was presented: the required declaration counts as presented, and
    // the optional one as declined. It is a consent like any other, with its proof.
    const zone = await eventOf(visitor, "consent", (event) => event.presented.includes("orders"));
    expect(zone.presented).toEqual(ZONE);
    expect(Object.keys(zone.offered)).toEqual(["order-updates"]);
    expect(zone.granted).toEqual([]);
    expect(zone.version).toBe(first.version);
    expect(zone.proof).toBeTruthy();

    // Not shown again for this version: not in the zone, and not outside it.
    for (const path of ["/account", "/", "/account"]) {
      await page.goto(path);
      await expect(page).toHaveURL(`${HOME.slice(0, -1)}${path}`);
    }
    await page.reload();
    await expect(page).toHaveURL(ACCOUNT);

    // The same API request passes the middleware now. The shop answers that nobody is signed
    // in. What was declined stays refused.
    expect((await page.request.post("/account/api/orders", ORDER)).status()).toBe(401);
    const declined = await page.request.post("/account/api/updates");
    expect(declined.status()).toBe(403);
    expect(await declined.json()).toMatchObject({ declarations: ["order-updates"] });
  });

  test("a signed-in customer answers for the zone, and its code runs inside it", async ({
    page,
  }) => {
    const user = "c-4001";
    await answerConsent(page, "Allow all");
    await signIn(page, user);
    await expect(page).toHaveURL(HOME);
    const merged = await eventOf(person(user), "merged");
    // The home page never presented the zone's declarations, so the merge carries none.
    expect(Object.keys(merged.carried)).not.toContain("order-updates");
    expect(merged.answered?.presented).not.toContain("orders");

    // Without the answer the account's requests in the zone are rejected too.
    await expect(async () => {
      expect((await page.request.post("/account/api/orders", ORDER)).status()).toBe(403);
    }).toPass({ timeout: 30_000 });

    await answerZoneConsent(page, "Allow selected", ["order-updates"]);
    await expect(page.locator("#who")).toHaveText(`Account of ${user}.`);
    const consent = await eventOf(person(user), "consent");
    expect(consent).toMatchObject({
      actor: person(user),
      presented: ZONE,
      granted: ["order-updates"],
    });

    expect((await page.request.post("/account/api/orders", ORDER)).status()).toBe(200);
    const updates = await page.request.post("/account/api/updates");
    expect(updates.status()).toBe(200);
    expect(await updates.json()).toEqual({ updates: true });
    await page.goto("/account");
    await expect(page).toHaveURL(ACCOUNT);
    await expect(page.locator("#orders li")).toHaveText(["Teapot"]);
  });
});
