import { verifyConsentProof } from "@consentedge/schema";
import { expect, test } from "@playwright/test";
import { APP, proofOf } from "../support/core.ts";
import {
  answerConsent,
  boxes,
  eventOf,
  feature,
  grantedAtCore,
  HOME,
  ON_CONSENT_PAGE,
  readToTheEnd,
  visitorOf,
} from "../support/site.ts";

/** The optional declarations a visitor in Germany is offered. `team` is an organisation's. */
const OFFERED = ["analytics", "loyalty", "preferences", "recommendations"];

test.describe("a visitor gives consent on the middleware's page", () => {
  test("the policy is shown as approved for this visitor, with every box unselected", async ({
    page,
    context,
  }) => {
    await page.goto("/");
    await expect(page).toHaveURL(ON_CONSENT_PAGE);
    const policy = page.locator("#consentedge-policy");
    // The template variables are filled by consentedge, from what was approved.
    await expect(policy).toContainText("Example Shop Ltd runs the example shop.");
    await expect(policy).toContainText("Questions about this policy go to privacy@example.org.");
    await expect(policy).not.toContainText("{{");
    // The conditional block: the visitor is in Germany.
    await expect(policy).toContainText("the data protection authority of the country you live in");
    await expect(policy).not.toContainText("consumer protection authority");
    // Grouped by category, the app's own category with its label; consentedge's section added.
    await expect(page.locator(".category > h2")).toHaveText([
      "Necessary",
      "Functionality",
      "Experience",
      "Insights",
      "Marketing",
    ]);
    await expect(page.locator("#d-consentedge")).toBeVisible();

    expect(
      await boxes(page).evaluateAll((all) => all.map((box) => box.getAttribute("value"))),
    ).toEqual(["preferences", "loyalty", "analytics", "recommendations"]);
    for (const box of await boxes(page).all()) await expect(box).not.toBeChecked();
    // Nothing is kept before a choice.
    expect(await context.cookies()).toEqual([]);
  });

  test("“Allow all”: the consent, its proof and its receipt are stored in core and verify", async ({
    page,
    context,
  }) => {
    await answerConsent(page, "Allow all");
    const visitor = await visitorOf(context);
    expect(visitor).toMatch(/^device:[A-Za-z0-9_-]{22}$/);

    const event = await eventOf(visitor, "consent");
    expect(event).toMatchObject({ app: APP, origin: "gate", version: 1, granted: OFFERED });
    expect(Object.keys(event.offered).toSorted()).toEqual(OFFERED);
    expect(await grantedAtCore(visitor)).toEqual(OFFERED);

    // Core verified the proof and the middleware's receipt before storing, and does so again.
    const inspection = await proofOf(event.id);
    expect(inspection).toMatchObject({
      verification: { ok: true },
      receipt: { verified: true, signer: "gate" },
      landingWithinButton: true,
      read: { endReached: true },
    });
    expect(inspection.proof).toMatchObject({
      surface: "consent_page",
      activation: "pointer",
      button: { id: "allow_all", text: "Allow all" },
    });
    expect(inspection.proof.summary.scrolls).toBeGreaterThan(0);
    // The same check of the proof with the schema package, as anyone with the record can make.
    expect(await verifyConsentProof(event, inspection.proof)).toMatchObject({ ok: true });

    // The shop sees the consent on the same visit, and the visitor is not asked again.
    await expect(feature(page, "statistics")).toHaveText("statistics: on");
    await expect(feature(page, "loyalty")).toHaveText("loyalty: on");
    await expect(feature(page, "team")).toHaveText("team: off");
    await page.reload();
    await expect(page).toHaveURL(HOME);
  });

  test("“Only required” grants nothing, whatever is ticked", async ({ page, context }) => {
    await answerConsent(page, "Only required", ["preferences"]);
    const visitor = await visitorOf(context);
    const event = await eventOf(visitor, "consent");
    expect(event.granted).toEqual([]);
    expect(Object.keys(event.offered).toSorted()).toEqual(OFFERED);
    expect((await proofOf(event.id)).proof.button).toMatchObject({
      id: "only_required",
      text: "Only required",
    });
    for (const name of ["themes", "statistics", "suggestions", "loyalty", "team"]) {
      await expect(feature(page, name)).toHaveText(`${name}: off`);
    }
    // The answer stands for this version of the policy.
    await page.reload();
    await expect(page).toHaveURL(HOME);
  });

  test("“Allow selected” grants the ticked boxes; a box brings what it depends on", async ({
    page,
    context,
  }) => {
    await page.goto("/");
    await expect(page).toHaveURL(ON_CONSENT_PAGE);
    // Suggestions need the page statistics.
    await page.getByLabel("Allow: Suggestions").check();
    await expect(page.getByLabel("Allow: Page statistics")).toBeChecked();
    await readToTheEnd(page);
    await page.getByRole("button", { name: "Allow selected", exact: true }).click();
    await expect(page).toHaveURL(HOME);

    const visitor = await visitorOf(context);
    const event = await eventOf(visitor, "consent");
    expect(event.granted).toEqual(["analytics", "recommendations"]);
    expect((await proofOf(event.id)).proof.button.text).toBe("Allow selected");
    await expect(feature(page, "suggestions")).toHaveText("suggestions: on");
    await expect(feature(page, "themes")).toHaveText("themes: off");
    // The feature the consent query let in is on the page, and it works.
    await expect(page.locator("#suggestions li")).toHaveText(["Green tea", "Teapot", "Two cups"]);
  });
});
