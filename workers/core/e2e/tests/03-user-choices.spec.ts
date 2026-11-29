import { APP, baseline, enablePurpose, privacyCentreLink, user } from "../support/api.ts";
import { expect, shot, test } from "../support/fixtures.ts";

interface Choices {
  purposes: { purpose: string; grant: { state: string } | null; entitled: boolean }[];
}

const newsletter = `${APP}/newsletter`;

async function grantState(name: string): Promise<string | undefined> {
  const { purposes } = await user<Choices>(name, "/choices");
  return purposes.find((purpose) => purpose.purpose === newsletter)?.grant?.state;
}

test.describe("user dashboard: choices", () => {
  test.beforeAll(async () => {
    await baseline();
    // New optional purposes start switched off for the deployment; the deployer offers this one.
    await enablePurpose(newsletter);
    if ((await grantState("ada")) === undefined) {
      await user("ada", "/choices", { body: { purpose: newsletter, granted: true } });
    }
  });

  test("without a link from the app there is nothing to see", async ({ page }) => {
    await page.goto("/user/");
    await expect(
      page.getByRole("heading", { name: "Open the privacy centre from the app" }),
    ).toBeVisible();
    await shot(page, "user-no-session");
  });

  test("a user withdraws an optional purpose with the switch that granted it", async ({ page }) => {
    await page.goto(await privacyCentreLink("ada"));
    await expect(page.getByRole("heading", { name: "Your choices", level: 1 })).toBeVisible();
    // The token has left the address bar; it lives in memory only.
    expect(new URL(page.url()).hash).toBe("");

    // Everything needed to decide stands next to the switch.
    const card = page.locator(`article[data-purpose="${newsletter}"]`);
    await expect(card.getByRole("heading", { name: "Newsletter" })).toBeVisible();
    await expect(card).toContainText("Once a month we send you news about new products");
    await expect(card).toContainText("based on your consent");
    await expect(card).toContainText("2 years");
    await expect(card).toContainText("mailer.example");
    await expect(card).toContainText("crm.example");
    await expect(card).toContainText("contact.email");

    const toggle = card.getByRole("switch", { name: "Consent to: Newsletter" });
    await expect(toggle).toBeChecked();
    await expect(card.getByTestId("choice-state")).toContainText("You switched this on on");
    await shot(page, "user-choices");

    // Withdrawing: one action on the same control, no dialog, no detour.
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(card.getByTestId("choice-state")).toContainText("You switched this off on");
    expect(await grantState("ada")).toBe("withdrawn");

    // Purposes that do not rely on consent have no switch.
    const account = page.locator(`article[data-purpose="${APP}/account"]`);
    await expect(account).toContainText("Always active");
    await expect(account.getByRole("switch")).toHaveCount(0);
    await expect(account).toContainText("3 years");
  });

  test("granting is one action on the same switch, by keyboard too", async ({ page }) => {
    await page.goto(await privacyCentreLink("bob"));
    const card = page.locator(`article[data-purpose="${newsletter}"]`);
    const toggle = card.getByRole("switch", { name: "Consent to: Newsletter" });
    await expect(toggle).not.toBeChecked();
    await expect(card).toContainText("Waiting for your decision");
    await expect(card.getByTestId("choice-state")).toContainText("You have not decided yet.");

    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toBeChecked();
    await expect(card.getByTestId("choice-state")).toContainText("You switched this on on");
    expect(await grantState("bob")).toBe("granted");

    // Withdrawing right after granting works at once: the same single action.
    await page.keyboard.press("Space");
    await expect(toggle).not.toBeChecked();
    expect(await grantState("bob")).toBe("withdrawn");
  });

  test("a consent right after a withdrawal has to wait, and the page says until when", async ({
    page,
  }) => {
    // The protocol lets a withdrawal win over any consent within the skew window after it. Core
    // refuses such a consent instead of recording one that does not count.
    await page.goto(await privacyCentreLink("bob"));
    const card = page.locator(`article[data-purpose="${newsletter}"]`);
    const toggle = card.getByRole("switch", { name: "Consent to: Newsletter" });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(card.getByTestId("choice-note")).toContainText("it can be switched on again from");
    await expect(toggle).not.toBeChecked();
    expect(await grantState("bob")).toBe("withdrawn");
  });

  test("a purpose the deployment does not offer cannot be switched on", async ({ page }) => {
    await page.goto(await privacyCentreLink("ada"));
    const card = page.locator(`article[data-purpose="${APP}/product-analytics"]`);
    await expect(card.getByRole("switch")).toBeDisabled();
    await expect(card).toContainText("does not offer this purpose at the moment");
  });

  test("the session is kept in memory only", async ({ page, context }) => {
    await page.goto(await privacyCentreLink("ada"));
    await expect(page.getByRole("heading", { name: "Your choices", level: 1 })).toBeVisible();
    expect(await context.cookies()).toEqual([]);
    expect(
      await page.evaluate(() => window.localStorage.length + window.sessionStorage.length),
    ).toBe(0);
    // Moving between views keeps the session; reloading ends it.
    await page.getByRole("link", { name: "History" }).click();
    await expect(page.getByRole("heading", { name: "History", level: 1 })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Consent withdrawn" }).first()).toBeVisible();
    await shot(page, "user-history");
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Open the privacy centre from the app" }),
    ).toBeVisible();
  });

  test("an identity token works once", async ({ page }) => {
    const link = await privacyCentreLink("ada");
    await page.goto(link);
    await expect(page.getByRole("heading", { name: "Your choices", level: 1 })).toBeVisible();
    await page.goto("/user/documents");
    await page.goto(link);
    await expect(page.getByRole("alert")).toContainText("This link was already used.");
  });

  test("the organisation is shown when the token carries one", async ({ page }) => {
    await page.goto(await privacyCentreLink("ada", { org: `org:${APP}/acme` }));
    const context = page.getByTestId("org-context");
    await expect(context).toContainText("Organisation: acme");
    await expect(context).toContainText("You are here as a member of this organisation.");
    await shot(page, "user-choices-organisation");
  });

  test("someone acting for an organisation cannot consent for its members", async ({ page }) => {
    await page.goto(
      await privacyCentreLink("ada", { subject: `org:${APP}/acme`, org: `org:${APP}/acme` }),
    );
    await expect(page.getByTestId("org-context")).toContainText("applies to the organisation");
    const card = page.locator(`article[data-purpose="${newsletter}"]`);
    await expect(card.getByRole("switch")).toBeDisabled();
    await expect(card).toContainText("Only the person concerned can decide this");
  });
});
