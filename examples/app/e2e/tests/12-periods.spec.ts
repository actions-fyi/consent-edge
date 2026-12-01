import { VISITOR_COOKIE_INSECURE } from "@consentedge/schema";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { DEFAULT_PERIODS, recordsOf, setPeriods } from "../support/core.ts";
import { SITE_ORIGIN } from "../support/ports.ts";
import {
  answerConsent,
  boxes,
  HOME,
  ON_CONSENT_PAGE,
  readToTheEnd,
  visitorOf,
} from "../support/site.ts";

/**
 * The two periods of the site, in seconds instead of months: a consent lasts 90 seconds, and
 * from 50 seconds before its end the party is asked again. Core accepts such a validity only
 * because the test environment lowers its limit (`MIN_VALIDITY_SECONDS`).
 */
const VALIDITY_MS = 90_000;
const LEAD_MS = 50_000;
const ASK_AGAIN_MS = VALIDITY_MS - LEAD_MS;
const SHORT = { validity: "PT90S", askAgainLead: "PT50S" };

const VIEW = { data: { path: "/products/tea" } };

/** When the browser drops the visitor cookie, in milliseconds; `undefined` without the cookie. */
async function cookieEnd(context: BrowserContext): Promise<number | undefined> {
  const cookie = (await context.cookies(SITE_ORIGIN)).find(
    (held) => held.name === VISITOR_COOKIE_INSECURE,
  );
  return cookie === undefined ? undefined : cookie.expires * 1000;
}

/** A visitor who allowed everything, and when: the time of the consent in the record. */
interface Visitor {
  context: BrowserContext;
  page: Page;
  subject: string;
  /** When the consent was given, in milliseconds. Both periods count from here. */
  at: number;
}

const consents = async (subject: string) =>
  (await recordsOf(subject)).events.filter((event) => event.type === "consent");

test.describe("the two periods of a consent", () => {
  test.afterAll(async () => {
    await setPeriods(DEFAULT_PERIODS);
  });

  test("the party is asked again before the end while the consent still counts; at the end it stops counting", async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    await setPeriods(SHORT);

    /** Allows everything as a new visitor, once the middleware works with the short periods. */
    async function visitor(): Promise<Visitor> {
      let made: Visitor | undefined;
      await expect(async () => {
        const context = await browser.newContext();
        const page = await context.newPage();
        await answerConsent(page, "Allow all");
        const end = await cookieEnd(context);
        // The visitor cookie lasts as long as the consent, counted from the consent. With the
        // default validity it would last a year.
        if (end === undefined || end - Date.now() > VALIDITY_MS) {
          await context.close();
          throw new Error("The middleware does not have the short periods yet");
        }
        made = { context, page, subject: await visitorOf(context), at: 0 };
      }).toPass({ timeout: 60_000 });
      if (!made) throw new Error("unreachable");
      await expect.poll(async () => (await consents(made!.subject)).length).toBe(1);
      const [consent] = await consents(made.subject);
      made.at = Date.parse(consent?.occurredAt ?? "");
      const end = await cookieEnd(made.context);
      // Browsers keep whole seconds.
      expect(Math.abs((end ?? 0) - (made.at + VALIDITY_MS))).toBeLessThan(2500);
      return made;
    }

    /** Opens the home page until it is the consent page; returns when that was. */
    async function askedAgain(who: Visitor): Promise<number> {
      await expect(async () => {
        await who.page.goto("/");
        await expect(who.page).toHaveURL(ON_CONSENT_PAGE, { timeout: 500 });
      }).toPass({ timeout: VALIDITY_MS, intervals: [1000] });
      return Date.now();
    }

    const stays = await visitor();
    const lapses = await visitor();

    // Early in the validity nobody is asked.
    for (const who of [stays, lapses]) {
      expect(Date.now() - who.at).toBeLessThan(ASK_AGAIN_MS);
      await who.page.goto("/");
      await expect(who.page).toHaveURL(HOME);
      expect((await who.page.request.post("/api/views", VIEW)).status()).toBe(200);
    }

    // From the validity minus the lead on, both are asked again, and not before. The old
    // consent keeps counting while the question is open.
    for (const who of [stays, lapses]) {
      const asked = await askedAgain(who);
      expect(asked - who.at).toBeGreaterThanOrEqual(ASK_AGAIN_MS);
      expect(asked - who.at).toBeLessThan(VALIDITY_MS);
      await expect(boxes(who.page)).toHaveCount(4);
      expect((await who.page.request.post("/api/views", VIEW)).status()).toBe(200);
    }

    // One of them answers. That is a new consent record of the same party, and a new validity
    // starts with it: the cookie is renewed, and nobody asks any more.
    await readToTheEnd(stays.page);
    await stays.page.getByRole("button", { name: "Allow all", exact: true }).click();
    await expect(stays.page).toHaveURL(HOME);
    expect(await visitorOf(stays.context)).toBe(stays.subject);
    await expect.poll(async () => (await consents(stays.subject)).length).toBe(2);
    const [, second] = await consents(stays.subject);
    const renewed = Date.parse(second?.occurredAt ?? "");
    expect(renewed - stays.at).toBeGreaterThanOrEqual(ASK_AGAIN_MS);
    expect(second?.version).toBe((await consents(stays.subject))[0]?.version);
    expect(
      Math.abs(((await cookieEnd(stays.context)) ?? 0) - (renewed + VALIDITY_MS)),
    ).toBeLessThan(2500);
    await stays.page.goto("/");
    await expect(stays.page).toHaveURL(HOME);

    // The other does not answer. The consent counts up to the validity and ends there.
    let lastAllowed = 0;
    let ended = 0;
    await expect(async () => {
      const before = Date.now();
      const status = (await lapses.page.request.post("/api/views", VIEW)).status();
      if (status === 200) lastAllowed = before;
      else ended = Date.now();
      expect(status).toBe(403);
    }).toPass({ timeout: VALIDITY_MS + 30_000, intervals: [1000] });
    expect(lastAllowed - lapses.at).toBeGreaterThan(ASK_AGAIN_MS);
    expect(lastAllowed - lapses.at).toBeLessThan(VALIDITY_MS);
    expect(ended - lapses.at).toBeGreaterThanOrEqual(VALIDITY_MS);
    // The visitor cookie ended with the consent.
    expect(await cookieEnd(lapses.context)).toBeUndefined();
    await lapses.page.goto("/");
    await expect(lapses.page).toHaveURL(ON_CONSENT_PAGE);

    // The one who answered is past the end of the first consent too, and still entitled: the
    // second consent counts, with a validity of its own.
    expect(Date.now() - stays.at).toBeGreaterThan(VALIDITY_MS);
    expect(Date.now() - renewed).toBeLessThan(VALIDITY_MS);
    expect((await stays.page.request.post("/api/views", VIEW)).status()).toBe(200);

    await stays.context.close();
    await lapses.context.close();
  });
});
