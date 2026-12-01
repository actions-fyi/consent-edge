/**
 * What the tests share on the browser side: the site as a visitor sees it.
 */
import {
  GATE_WELL_KNOWN,
  IDENTITY_COOKIE_INSECURE,
  PARTY_COOKIE_INSECURE,
  RETURN_PARAMETER,
  VISITOR_COOKIE_INSECURE,
  type StoredEvent,
} from "@consentedge/schema";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { accessHeaders, APP, PRIVACY_CONTACT, recordsOf } from "./core.ts";
import { CORE_ORIGIN, SITE_ORIGIN } from "./ports.ts";

/** The middleware's pages. */
export const CONSENT_PATH = GATE_WELL_KNOWN.consent;
export const POLICY_PATH = GATE_WELL_KNOWN.policy;
export const MERGE_PATH = GATE_WELL_KNOWN.merge;

/** The home page of the shop. */
export const HOME = `${SITE_ORIGIN}/`;

/** The URL of one of the middleware's pages that returns to the home page. */
const returning = (path: string): string => `${SITE_ORIGIN}${path}?${RETURN_PARAMETER}=%2F`;
export const ON_CONSENT_PAGE = returning(CONSENT_PATH);
export const ON_MERGE_PAGE = returning(MERGE_PATH);

/** The account area of the shop: a zone with declarations of its own. */
export const ACCOUNT = `${SITE_ORIGIN}/account`;
/** The consent page a party gets on entering the account area. */
export const ON_ZONE_CONSENT_PAGE = `${SITE_ORIGIN}${CONSENT_PATH}?${RETURN_PARAMETER}=%2Faccount`;

/** The three buttons of the consent page, by their text. */
export type ConsentButton = "Allow all" | "Only required" | "Allow selected";

/** The boxes of the consent page: one per optional declaration that is offered. */
export const boxes = (page: Page) => page.locator('input[name="declaration"]');

/** The line of a feature on the shop's home page: `on` or `off`. */
export const feature = (page: Page, name: string) =>
  page.locator(`#features li[data-feature="${name}"]`);

/**
 * Reads the page to its end as a visitor does, with the pointer on the page. The consent page
 * records this as the proof of read.
 */
export async function readToTheEnd(page: Page): Promise<void> {
  await page.mouse.move(400, 300, { steps: 5 });
  for (let turn = 0; turn < 40; turn += 1) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(20);
  }
}

/**
 * Opens the home page as a party that must be asked, ticks the named boxes, and presses a
 * button of the consent page. Ends on the home page.
 */
export async function answerConsent(
  page: Page,
  button: ConsentButton,
  ticked: string[] = [],
): Promise<void> {
  await page.goto("/");
  await expect(page).toHaveURL(ON_CONSENT_PAGE);
  for (const id of ticked) await page.locator(`input[name="declaration"][value="${id}"]`).check();
  await readToTheEnd(page);
  await page.getByRole("button", { name: button, exact: true }).click();
  await expect(page).toHaveURL(HOME);
}

/**
 * Enters the account area as a party that has not answered for it, ticks the named boxes and
 * presses a button of the zone's consent page. Ends on the account page.
 */
export async function answerZoneConsent(
  page: Page,
  button: ConsentButton,
  ticked: string[] = [],
): Promise<void> {
  await expect(async () => {
    await page.goto("/account");
    await expect(page).toHaveURL(ON_ZONE_CONSENT_PAGE, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  for (const id of ticked) await page.locator(`input[name="declaration"][value="${id}"]`).check();
  await readToTheEnd(page);
  await page.getByRole("button", { name: button, exact: true }).click();
  await expect(page).toHaveURL(ACCOUNT);
}

/** The names of the browser's cookies for the site, without the middleware's own. */
export async function cookieNames(context: BrowserContext): Promise<string[]> {
  const own = new Set([VISITOR_COOKIE_INSECURE, IDENTITY_COOKIE_INSECURE, PARTY_COOKIE_INSECURE]);
  return (await context.cookies(SITE_ORIGIN))
    .map((cookie) => cookie.name)
    .filter((name) => !own.has(name))
    .toSorted();
}

/** What the page's origin keeps in local storage. */
export const stored = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));

/** The subject of the visitor cookie, which scripts cannot read: `device:` and a random ID. */
export async function visitorOf(context: BrowserContext): Promise<string> {
  const cookie = (await context.cookies(SITE_ORIGIN)).find(
    (held) => held.name === VISITOR_COOKIE_INSECURE,
  );
  const payload = cookie?.value.split(".")[1];
  if (payload === undefined) throw new Error("The browser has no visitor cookie");
  return (JSON.parse(Buffer.from(payload, "base64url").toString()) as { sub: string }).sub;
}

/** The subject core knows a customer of the shop by. */
export const person = (user: string): string => `person:${APP}/${user}`;

/** Signs in on the shop's home page. The sign-in is a stub: it takes the customer number. */
export async function signIn(
  page: Page,
  user: string,
  organisation?: { id: string; representative: boolean },
): Promise<void> {
  await page.getByLabel("Customer number").fill(user);
  if (organisation) {
    await page.getByLabel("Organisation (optional)").fill(organisation.id);
    if (organisation.representative) {
      await page.getByLabel("I may decide for the organisation").check();
    }
  }
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** A consent record. */
export type ConsentEvent = Extract<StoredEvent, { type: "consent" }>;

/**
 * Waits until core holds an event of a party that fits, and returns the latest such. The
 * middleware sends records after the response.
 */
export async function eventOf<T extends StoredEvent["type"]>(
  subject: string,
  type: T,
  fits: (event: Extract<StoredEvent, { type: T }>) => boolean = () => true,
): Promise<Extract<StoredEvent, { type: T }>> {
  let found: Extract<StoredEvent, { type: T }> | undefined;
  await expect
    .poll(
      async () => {
        const { events } = await recordsOf(subject);
        found = events.findLast(
          (event): event is Extract<StoredEvent, { type: T }> =>
            event.type === type && fits(event as Extract<StoredEvent, { type: T }>),
        );
        return found !== undefined;
      },
      { message: `core holds a ${type} event of ${subject}`, timeout: 20_000 },
    )
    .toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}

/** The declarations core reads as granted for a party, sorted. */
export async function grantedAtCore(subject: string): Promise<string[]> {
  const { state } = await recordsOf(subject);
  return Object.entries(state.grants)
    .filter(([, grant]) => grant.state === "granted")
    .map(([id]) => id)
    .toSorted();
}

/**
 * A browser context signed in to the admin dashboard as the privacy contact: every request to
 * core carries the header Cloudflare Access adds for a signed-in administrator.
 */
export async function adminContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: CORE_ORIGIN,
    extraHTTPHeaders: await accessHeaders(PRIVACY_CONTACT),
  });
}
