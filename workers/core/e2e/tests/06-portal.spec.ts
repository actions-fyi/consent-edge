import type { Page } from "@playwright/test";
import { APP, PRIVACY_CONTACT, admin, baseline, privacyCentreLink, user } from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

interface Choices {
  state: { grants: Record<string, { state: string }>; answered: { version: number } | null };
}
interface Inspection {
  proof: {
    surface: string;
    activation: string;
    landing: { x: number; y: number } | null;
    endReached: boolean;
    button: { id: string; text: string; rect: { width: number; height: number } };
    summary: { samples: number; inputs: string[] };
  };
  verification: { ok: boolean };
  receipt: { verified: boolean; signer: string };
  landingWithinButton: boolean | null;
  event: { origin: string; granted: string[]; offered: Record<string, unknown> } | null;
}
interface Events {
  entries: { event: { id: string; type: string; origin: string } }[];
}

const grantOf = async (name: string, declaration: string): Promise<string | undefined> =>
  (await user<Choices>(name, "/choices")).state.grants[declaration]?.state;

/** The newest consent record of a user, as the admin API inspects its proof. */
async function latestProof(name: string): Promise<Inspection> {
  const { entries } = await admin<Events>(
    `/events?subject=${encodeURIComponent(`person:${APP}/${name}`)}&type=consent`,
  );
  const id = entries.at(-1)?.event.id ?? "";
  return admin<Inspection>(`/apps/${APP}/consents/${encodeURIComponent(id)}`);
}

async function open(page: Page, name: string, more?: Parameters<typeof privacyCentreLink>[1]) {
  await page.goto(await privacyCentreLink(name, more));
  await expect(page.getByRole("heading", { name: "Your choices", level: 1 })).toBeVisible();
}

test.describe("privacy portal", () => {
  test.beforeAll(async () => {
    await baseline();
  });

  test("without a link from the app the portal explains itself", async ({ page }) => {
    await page.goto("/user/");
    await expect(
      page.getByRole("heading", { name: "Open the privacy portal from the app" }),
    ).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await shot(page, "portal-no-session");
  });

  test("choices are grouped by category, each block's text next to its switch", async ({
    page,
  }) => {
    await open(page, "grace");
    // The token is taken from the address bar at once.
    await expect(page).toHaveURL(/\/user\/$/);
    await expect(page.getByTestId("context")).toContainText(`For your account at ${APP}`);
    await expect(page.getByTestId("tally")).toHaveText("Allowed: 0 of 2");

    const categories = page.locator("section[data-category]");
    await expect(categories).toHaveCount(3);
    await expect(categories.getByRole("heading", { level: 2 })).toHaveText([
      "Necessary",
      "Functionality",
      "Measurement",
    ]);

    const newsletter = page.locator('[data-declaration="newsletter"]');
    await expect(newsletter.getByRole("heading", { name: "Newsletter" })).toBeVisible();
    await expect(newsletter).toContainText("we send you news about new products");
    const toggle = newsletter.getByRole("switch", { name: "Allow: Newsletter" });
    await expect(toggle).not.toBeChecked();
    // The switch is described by the text it decides about.
    const describedBy = (await toggle.getAttribute("aria-describedby")) ?? "";
    await expect(page.locator(`#${describedBy.split(" ")[0]}`)).toContainText(
      "a month we send you news",
    );
    await expect(newsletter.getByTestId("choice-state")).toContainText("You have not decided yet");

    // What does not depend on consent is listed, without a switch.
    const account = page.locator('[data-declaration="account"]');
    await expect(account).toContainText("Always active");
    await expect(account.getByRole("switch")).toHaveCount(0);
    // consentedge's own processing is part of every policy.
    await expect(page.locator('[data-declaration="consentedge"]')).toContainText("Always active");
    await shot(page, "portal-choices");
  });

  test("allowing records the consent with its proof, and withdrawing is the same single press", async ({
    page,
  }) => {
    await open(page, "grace");
    const card = page.locator('[data-declaration="newsletter"]');
    const toggle = card.getByRole("switch", { name: "Allow: Newsletter" });

    // Reading down to the switch, then one press.
    await page.mouse.move(200, 200);
    await page.mouse.move(400, 300, { steps: 5 });
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(card.getByRole("status")).toHaveText("Saved: allowed.");
    await expect(card.getByTestId("choice-state")).toContainText("You allowed this on");
    await expect(page.getByTestId("tally")).toHaveText("Allowed: 1 of 2");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(await grantOf("grace", "newsletter")).toBe("granted");
    await shot(page, "portal-choices-allowed");

    // Core holds the proof of this act: recorded by this page, verified, signed by core.
    const proof = await latestProof("grace");
    expect(proof.event).toMatchObject({ origin: "core", granted: ["newsletter"] });
    expect(Object.keys(proof.event?.offered ?? {})).toEqual(["newsletter"]);
    expect(proof.proof.surface).toBe("portal");
    expect(proof.proof.button.id).toBe("confirm");
    expect(proof.proof.button.text).toBe("Allow: Newsletter");
    expect(proof.proof.button.rect.width).toBeGreaterThan(20);
    expect(proof.proof.activation).toBe("pointer");
    expect(proof.proof.landing).not.toBeNull();
    expect(proof.landingWithinButton).toBe(true);
    expect(proof.proof.endReached).toBe(true);
    expect(proof.proof.summary.samples).toBeGreaterThan(3);
    expect(proof.proof.summary.inputs).toEqual(["pointer"]);
    expect(proof.verification.ok).toBe(true);
    expect(proof.receipt).toEqual({ verified: true, signer: "core" });

    // Withdrawing: the same control, one press, no question asked. It takes effect at once.
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(card.getByRole("status")).toHaveText("Saved: withdrawn. It has stopped.");
    await expect(card.getByTestId("choice-state")).toContainText("You withdrew your consent.");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(await grantOf("grace", "newsletter")).toBe("withdrawn");
    await shot(page, "portal-choices-withdrawn");

    // And allowing again is as easy; each consent has a proof of its own.
    await toggle.click();
    await expect(toggle).toBeChecked();
    expect(await grantOf("grace", "newsletter")).toBe("granted");
    const { entries } = await admin<Events>(
      `/events?subject=${encodeURIComponent(`person:${APP}/grace`)}`,
    );
    expect(entries.map((entry) => entry.event.type)).toEqual(["consent", "withdrawn", "consent"]);
    expect(new Set(entries.map((entry) => entry.event.origin))).toEqual(new Set(["core"]));
    expect((await latestProof("grace")).verification.ok).toBe(true);
  });

  test("the keyboard allows and withdraws as well, and its proof has no landing point", async ({
    page,
  }) => {
    await open(page, "kim");
    const toggle = page.getByRole("switch", { name: "Allow: Product analytics" });
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toBeChecked();
    expect(await grantOf("kim", "product-analytics")).toBe("granted");
    const proof = await latestProof("kim");
    expect(proof.proof.activation).toBe("keyboard");
    expect(proof.proof.landing).toBeNull();
    expect(proof.landingWithinButton).toBeNull();
    expect(proof.proof.summary.inputs).toEqual(["keyboard"]);
    expect(proof.verification.ok).toBe(true);

    await page.keyboard.press("Enter");
    await expect(toggle).not.toBeChecked();
    expect(await grantOf("kim", "product-analytics")).toBe("withdrawn");
  });

  test("the portal's proof can be replayed in the admin dashboard", async ({ browser }) => {
    const { entries } = await admin<Events>(
      `/events?subject=${encodeURIComponent(`person:${APP}/grace`)}&type=consent`,
    );
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/records/${APP}/${encodeURIComponent(entries[0]?.event.id ?? "")}`);
    await expect(page.getByTestId("proof-verification")).toContainText("The proof verifies");
    await expect(page.getByTestId("proof-receipt")).toContainText("signed by core");
    await expect(page.getByTestId("proof-button-text")).toHaveText("“Allow: Newsletter”");
    await expect(page.getByText("the privacy portal", { exact: true })).toBeVisible();
    await expect(page.getByTestId("replay-landing")).toBeVisible();
    await shot(page, "admin-proof-portal");
    await context.close();
  });

  test("the policy can be read as it applies here, in every version that was in force", async ({
    page,
  }) => {
    await open(page, "grace");
    await page.getByRole("link", { name: "Privacy policy", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Privacy policy", level: 1 })).toBeVisible();
    await expect(page.getByTestId("answered")).toContainText("You last answered version");
    const versions = page.getByTestId("versions").getByRole("listitem");
    await expect(versions.first()).toContainText("In force");
    await shot(page, "portal-versions");

    await versions.first().getByRole("link").click();
    const text = page.getByTestId("policy-text");
    await expect(text).toContainText("Acme Shop GmbH runs this shop.");
    await expect(text.getByRole("heading", { name: "Newsletter" })).toBeVisible();
    // No template tag and no marker of the file reaches a reader.
    await expect(text).not.toContainText("{{");
    await expect(text).not.toContainText("consentedge:declaration");
    await shot(page, "portal-version");
  });

  test("a member who does not act for the organisation reads its choices only", async ({
    page,
  }) => {
    await open(page, "mia", { subject: `org:${APP}/acme`, authority: ["data.request"] });
    await expect(page.getByTestId("org-context")).toContainText("Organisation: acme");
    await expect(page.getByTestId("read-only")).toBeVisible();
    const toggles = page.getByRole("switch");
    await expect(toggles).toHaveCount(2);
    for (const toggle of await toggles.all()) await expect(toggle).toBeDisabled();
  });

  test("the Global Privacy Control signal is said, and can be overruled here", async ({
    browser,
  }) => {
    const context = await browser.newContext({ extraHTTPHeaders: { "Sec-GPC": "1" } });
    const page = await context.newPage();
    await open(page, "noor");
    await expect(page.getByTestId("gpc-note")).toContainText("Global Privacy Control");
    // Whatever the signal refuses where this test runs, the switches stay usable.
    for (const toggle of await page.getByRole("switch").all()) await expect(toggle).toBeEnabled();
    await context.close();
  });

  test("the portal stores nothing in the browser, and a reload ends the session", async ({
    page,
  }) => {
    await open(page, "grace");
    expect(await page.evaluate(() => window.localStorage.length + document.cookie.length)).toBe(0);
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Open the privacy portal from the app" }),
    ).toBeVisible();
  });

  test("the portal is available in German", async ({ page }) => {
    await open(page, "grace");
    await page.getByRole("button", { name: "Deutsch" }).click();
    await expect(
      page.getByRole("heading", { name: "Ihre Entscheidungen", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("switch", { name: "Erlauben: Newsletter" })).toBeVisible();
    await shot(page, "portal-choices-de");
  });
});
