import { verifyConsentProof, verifyConsentReceipt } from "@consentedge/schema";
import { expect, test, type Page } from "@playwright/test";
import { SITE_ORIGIN } from "../support/ports.ts";
import {
  CONSENT_PATH,
  consentOf,
  DEVICE_SUBJECT,
  gateKeys,
  html,
  inTurn,
  KEY_SAMPLE,
  ON_CONSENT_PAGE,
  pages,
  POLICY_PATH,
  VISITOR_COOKIE,
  visitorOf,
} from "../support/site.ts";

/** The test policy offers at least this many optional declarations everywhere. */
const OFFERED_EVERYWHERE = 3;
/** Where the pointer rests while the visitor reads, and in how many steps it gets there. */
const POINTER_X = 400;
const POINTER_Y = 300;
const POINTER_STEPS = 5;
/** The wheel turns that take the visitor to the end of the policy, and the pause between two. */
const WHEEL_TURNS = 40;
const WHEEL_BY = 400;
const WHEEL_PAUSE_MS = 20;
/** The key presses of the keyboard test: three boxes, one Tab, one Enter. */
const KEY_PRESSES = 5;
const DESKTOP_WIDTH = 1280;
const DESKTOP_HEIGHT = 800;
const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const DESKTOP = { width: DESKTOP_WIDTH, height: DESKTOP_HEIGHT };
const PHONE = { width: PHONE_WIDTH, height: PHONE_HEIGHT };
/** Screenshots are taken at twice the CSS resolution. */
const SCALE = 2;

test.beforeAll(async () => {
  await pages({
    "/": html("<h1>Home</h1>"),
    "/stats": html("<h1>Statistics</h1>", "performance-tracking"),
  });
});

const boxes = (page: Page) => page.locator('input[name="declaration"]');
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Checks what core received as core would: the proof, the choices and the receipt. */
async function verified(subject: string | undefined) {
  const { event, request } = await consentOf(subject);
  expect(await verifyConsentProof(event, request.proof)).toMatchObject({ ok: true });
  await verifyConsentReceipt(request.receipt, request.event, await gateKeys());
  expect(event.origin).toBe("gate");
  return { event, proof: request.proof };
}

test("a visitor reads the policy, allows all, and the proof verifies", async ({
  page,
  context,
}) => {
  const requests: { method: string; url: string }[] = [];
  page.on("request", (request) => requests.push({ method: request.method(), url: request.url() }));

  // A page that needs consent is answered with the consent page.
  await page.goto("/stats");
  await expect(page).toHaveURL(ON_CONSENT_PAGE);
  expect(new URL(page.url()).searchParams.get("return")).toBe("/stats");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your privacy choices");
  // The policy is shown as approved: the variable is filled, consentedge's own section is there.
  await expect(page.locator("#consentedge-policy")).toContainText("Questions go to Jo Privacy.");
  await expect(page.locator("#d-consentedge")).toBeVisible();

  // Every optional box is unselected.
  expect(await boxes(page).count()).toBeGreaterThanOrEqual(OFFERED_EVERYWHERE);
  await inTurn(await boxes(page).all(), (box) => expect(box).not.toBeChecked());

  // The buttons stand below the policy, and the two main ones are equally prominent.
  const policy = await page.locator("#consentedge-policy").boundingBox();
  const all = await button(page, "Allow all").boundingBox();
  const required = await button(page, "Only required").boundingBox();
  if (!policy || !all || !required) throw new Error("The page has no policy or buttons");
  expect(all.y).toBeGreaterThanOrEqual(policy.y + policy.height);
  expect(required.y).toBeGreaterThanOrEqual(policy.y + policy.height);
  expect([required.width, required.height]).toEqual([all.width, all.height]);
  const style = (name: string) =>
    button(page, name).evaluate((element) => {
      const computed = getComputedStyle(element);
      return [computed.backgroundColor, computed.color, computed.fontSize, computed.fontWeight];
    });
  expect(await style("Only required")).toEqual(await style("Allow all"));
  expect(await style("Allow selected")).not.toEqual(await style("Allow all"));

  // Reading: the visitor scrolls to the end, with the pointer on the page.
  await page.mouse.move(POINTER_X, POINTER_Y, { steps: POINTER_STEPS });
  await inTurn(Array.from({ length: WHEEL_TURNS }), async () => {
    await page.mouse.wheel(0, WHEEL_BY);
    await page.waitForTimeout(WHEEL_PAUSE_MS);
  });

  // Until a button is pressed there is no cookie, nothing was sent, and nobody else was asked.
  expect(await context.cookies()).toEqual([]);
  expect(requests.filter((request) => request.method !== "GET")).toEqual([]);
  expect(requests.filter((request) => !request.url.startsWith(`${SITE_ORIGIN}/`))).toEqual([]);

  await button(page, "Allow all").click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/stats`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Statistics");

  // The visitor cookie exists only now, and scripts cannot read it.
  const cookie = (await context.cookies()).find((held) => held.name === VISITOR_COOKIE);
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
  expect(await page.evaluate(() => document.cookie)).toBe("");
  const visitor = await visitorOf(context);
  expect(visitor).toMatch(DEVICE_SUBJECT);

  const { event, proof } = await verified(visitor);
  expect(event.granted).toEqual(Object.keys(event.offered).toSorted());
  expect(event.granted).toContain("performance-tracking");
  expect(proof).toMatchObject({
    surface: "consent_page",
    activation: "pointer",
    endReached: true,
    button: { id: "allow_all", text: "Allow all" },
  });
  expect(proof.summary.scrolls).toBeGreaterThan(0);
  expect(proof.summary.pointerMoves).toBeGreaterThan(0);
  expect(proof.summary.inputs).toContain("pointer");
  // The click landed within the button's boundaries, as recorded in this browser.
  const { landing } = proof;
  const { rect } = proof.button;
  if (!landing) throw new Error("A click has a landing point");
  expect(landing.x).toBeGreaterThanOrEqual(rect.x);
  expect(landing.x).toBeLessThanOrEqual(rect.x + rect.width);
  expect(landing.y).toBeGreaterThanOrEqual(rect.y);
  expect(landing.y).toBeLessThanOrEqual(rect.y + rect.height);

  // The visitor is not asked again.
  await page.goto("/");
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
});

test("“Only required” grants nothing, and the visitor is not asked again", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(ON_CONSENT_PAGE);
  // A ticked box does not matter to this button.
  await page.getByLabel("Allow: Newsletter").check();
  await button(page, "Only required").click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);

  const { event, proof } = await verified(await visitorOf(context));
  expect(event.granted).toEqual([]);
  expect(Object.keys(event.offered)).toContain("newsletter");
  expect(proof.button).toMatchObject({ id: "only_required", text: "Only required" });

  // The answer stands: pages that need nothing optional are served without a question.
  await page.reload();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home");
  // The policy page states the choice.
  await page.goto(POLICY_PATH);
  await expect(page.locator('li[data-declaration="newsletter"]')).toHaveAttribute(
    "data-choice",
    "declined",
  );
  // A page whose route needs a declined declaration is served all the same, without the
  // feature: nobody is asked twice for one policy version, and no page depends on consent
  // (protocol §12, "Validation before forwarding").
  await page.goto("/stats");
  await expect(page).toHaveURL(`${SITE_ORIGIN}/stats`);
});

test("“Allow selected” with the keyboard grants the ticked boxes", async ({ page, context }) => {
  await page.goto("/");
  await expect(page).toHaveURL(ON_CONSENT_PAGE);

  // A box that needs another is ticked with it, and unticked with it.
  const heatmaps = page.getByLabel("Allow: Heatmaps");
  const tracking = page.getByLabel("Allow: Performance measurement");
  await heatmaps.focus();
  await page.keyboard.press("Space");
  await expect(tracking).toBeChecked();
  await tracking.focus();
  await page.keyboard.press("Space");
  await expect(heatmaps).not.toBeChecked();

  await page.getByLabel("Allow: Newsletter").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await button(page, "Allow selected").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);

  const { event, proof } = await verified(await visitorOf(context));
  expect(event.granted).toEqual(["newsletter"]);
  expect(proof).toMatchObject({
    activation: "keyboard",
    landing: null,
    button: { id: "allow_selected", text: "Allow selected" },
  });
  expect(proof.summary.inputs).toContain("keyboard");
  expect(proof.summary.keys).toBe(KEY_PRESSES);
  // Which keys were pressed is not in the trace: classes only.
  const keys = proof.trace.split(";").filter((sample) => sample.startsWith("k"));
  expect(keys).toHaveLength(KEY_PRESSES);
  expect(keys.filter((sample) => !KEY_SAMPLE.test(sample))).toEqual([]);
});

test("a tap on a phone is recorded as touch and verifies", async ({ browser }) => {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page).toHaveURL(ON_CONSENT_PAGE);
  // Nothing is wider than the screen.
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(PHONE.width);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await button(page, "Allow all").tap();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);

  const { proof } = await verified(await visitorOf(context));
  expect(proof).toMatchObject({ activation: "touch", endReached: true });
  expect(proof.summary.inputs).toContain("touch");
  expect(proof.viewport.width).toBe(PHONE.width);
  await context.close();
});

test("the consent page follows the dark colour scheme", async ({ browser }) => {
  const background = async (colorScheme: "light" | "dark") => {
    const context = await browser.newContext({ colorScheme });
    const page = await context.newPage();
    await page.goto(`${CONSENT_PATH}?return=%2F`);
    const colour = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await context.close();
    return colour;
  };
  expect(await background("dark")).not.toBe(await background("light"));
});

const screens = process.env["GATE_SCREENSHOTS"];

test("screenshots of the consent page", async ({ browser }) => {
  test.skip(!screens, "Set GATE_SCREENSHOTS to a directory to take them");
  const shots = Object.entries({ desktop: DESKTOP, phone: PHONE }).flatMap(([name, viewport]) =>
    (["light", "dark"] as const).map((colorScheme) => ({ name, viewport, colorScheme })),
  );
  await inTurn(shots, async ({ name, viewport, colorScheme }) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: SCALE, colorScheme });
    const page = await context.newPage();
    await page.goto(`${CONSENT_PATH}?return=%2F`);
    const file = `${screens}/consent-${name}-${colorScheme}`;
    await page.screenshot({ path: `${file}.png`, fullPage: true });
    await page.locator("#choice").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${file}-end.png` });
    await context.close();
  });
});
