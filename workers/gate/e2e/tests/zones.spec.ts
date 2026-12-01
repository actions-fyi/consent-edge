import { verifyConsentProof } from "@consentedge/schema";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { SITE_ORIGIN } from "../support/ports.ts";
import {
  CONSENT_PATH,
  consentOf,
  findingOf,
  html,
  inTurn,
  ON_CONSENT_PAGE,
  pages,
  visitorOf,
} from "../support/site.ts";

/** A page of the app whose script writes a cookie and a storage key of the portal's declaration. */
const writes = (title: string, suffix: string, processed: string) =>
  html(
    `<h1>${title}</h1>
<script>
  document.cookie = "_portal_${suffix}=1; path=/";
  localStorage.setItem("portal.${suffix}", "1");
</script>`,
    processed,
  );

/** Where the pointer rests while the visitor reads, and the wheel turns that reach the end. */
const POINTER_X = 400;
const POINTER_Y = 300;
const WHEEL_TURNS = 30;
const WHEEL_BY = 400;
const WHEEL_PAUSE_MS = 20;

const cookieNames = async (context: BrowserContext): Promise<string[]> =>
  (await context.cookies())
    .map((cookie) => cookie.name)
    .filter((name) => name !== "consentedge-identity")
    .toSorted();

const stored = (page: Page): Promise<string[]> =>
  page.evaluate(() => Object.keys(localStorage).toSorted());

const boxes = (page: Page) => page.locator('input[name="declaration"]');

test("entering a zone asks for the zone's declarations only, and they count only there", async ({
  page,
  context,
}) => {
  await pages({
    "/": html("<h1>Home</h1>"),
    "/portal/orders": writes("Orders", "in", "portal-terms, portal-insights"),
    "/elsewhere": writes("Elsewhere", "out", ""),
  });

  // The first visit, outside the portal: the portal's declarations are not asked for.
  await page.goto("/");
  await expect(page).toHaveURL(ON_CONSENT_PAGE);
  await expect(page.locator('input[value="portal-insights"]')).toHaveCount(0);
  await expect(page.locator('input[value="newsletter"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Only required", exact: true }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
  const visitor = await visitorOf(context);

  // Entering the portal: the consent page, for the page the visitor wanted.
  await page.goto("/portal/orders");
  await expect(page).toHaveURL(`${SITE_ORIGIN}${CONSENT_PATH}?return=%2Fportal%2Forders`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your privacy choices");
  // It shows the zone's two declarations and no other: one with a box, unselected, and the
  // required one without.
  await expect(boxes(page)).toHaveCount(1);
  await expect(boxes(page)).toHaveValue("portal-insights");
  await expect(boxes(page)).not.toBeChecked();
  await expect(page.locator("#d-portal-terms")).toContainText(
    "This is required to use the portal.",
  );
  await expect(page.locator("#d-portal-terms input")).toHaveCount(0);
  await expect(page.locator("#d-newsletter")).toHaveCount(0);
  await expect(page.locator("#d-account")).toHaveCount(0);
  // The same three buttons.
  await expect(page.locator("button[data-button]")).toHaveText([
    "Allow all",
    "Only required",
    "Allow selected",
  ]);

  // The visitor reads to the end, as on any consent page, ticks the box and chooses.
  await page.mouse.move(POINTER_X, POINTER_Y);
  await inTurn(Array.from({ length: WHEEL_TURNS }), async () => {
    await page.mouse.wheel(0, WHEEL_BY);
    await page.waitForTimeout(WHEEL_PAUSE_MS);
  });
  await boxes(page).check();
  await page.getByRole("button", { name: "Allow selected", exact: true }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/portal/orders`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Orders");

  // The record says what was presented, for the same visitor, with a proof that verifies.
  expect(await visitorOf(context)).toBe(visitor);
  await expect
    .poll(async () => (await consentOf(visitor)).event.presented, { timeout: 20_000 })
    .toEqual(["portal-insights", "portal-terms"]);
  const { event, request } = await consentOf(visitor);
  expect(Object.keys(event.offered)).toEqual(["portal-insights"]);
  expect(event.granted).toEqual(["portal-insights"]);
  expect(await verifyConsentProof(event, request.proof)).toMatchObject({ ok: true });
  expect(request.proof).toMatchObject({ surface: "consent_page", endReached: true });

  // Inside the zone the declaration's cookie and storage key are written.
  expect(await cookieNames(context)).toEqual(["_portal_in", "consentedge"]);
  expect(await stored(page)).toEqual(["portal.in"]);

  // Outside the zone the same writes are refused, and reported as that. What was written
  // inside stays: leaving a zone expires nothing.
  await page.goto("/elsewhere");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Elsewhere");
  expect(await cookieNames(context)).toEqual(["_portal_in", "consentedge"]);
  expect(await stored(page)).toEqual(["portal.in"]);
  expect(
    await findingOf((finding) => finding.kind === "cookie" && finding.name === "_portal_out"),
  ).toMatchObject({
    decision: "outside_zone",
    declaration: "portal-insights",
    where: { path: "/elsewhere", source: "document_cookie" },
  });
  expect(
    await findingOf((finding) => finding.kind === "storage" && finding.name === "portal.out"),
  ).toMatchObject({ decision: "outside_zone", declaration: "portal-insights" });

  // The visitor is not asked again for the zone, on any of its pages.
  await page.goto("/portal/orders");
  await expect(page).toHaveURL(`${SITE_ORIGIN}/portal/orders`);
});

test("an API request inside a zone is refused until the zone's page was answered", async ({
  page,
}) => {
  await pages({
    "/": html("<h1>Home</h1>"),
    "/portal": html("<h1>Portal</h1>", "portal-terms"),
    "/portal/api/orders": {
      headers: [
        ["content-type", "application/json"],
        ["Consentedge-Processed", "portal-terms"],
      ],
      body: "{}",
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Allow all", exact: true }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);

  const call = () =>
    page.evaluate(async () => {
      const response = await fetch("/portal/api/orders", {
        headers: { accept: "application/json" },
      });
      const body = (await response.json()) as { declarations?: string[] };
      return { status: response.status, declarations: body.declarations };
    });
  const FORBIDDEN = 403;
  const OK = 200;
  expect(await call()).toEqual({ status: FORBIDDEN, declarations: ["portal-terms"] });

  await page.goto("/portal");
  await expect(page).toHaveURL(`${SITE_ORIGIN}${CONSENT_PATH}?return=%2Fportal`);
  await page.getByRole("button", { name: "Only required", exact: true }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/portal`);
  expect((await call()).status).toBe(OK);
});
