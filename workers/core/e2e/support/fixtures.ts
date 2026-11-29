/**
 * What the end-to-end tests share on the browser side.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { accessHeaders } from "./api.ts";

/**
 * A browser context signed in to the admin dashboard as `email`: every request carries the header
 * Cloudflare Access adds for a signed-in administrator. The dashboard itself holds nothing.
 */
export async function adminContext(browser: Browser, email: string): Promise<BrowserContext> {
  return browser.newContext({ extraHTTPHeaders: await accessHeaders(email) });
}

/** Where screenshots go; unset means none are taken. */
const SCREENSHOT_DIR = process.env["SCREENSHOT_DIR"];

/** Takes a full-page screenshot of a main view, if `SCREENSHOT_DIR` is set. */
export async function shot(page: Page, name: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`), fullPage: true });
}

/**
 * Tests with a watch on the page: a request to any other origin, a violation of the content
 * security policy or an error in the page fails the test. The dashboards make no third-party
 * requests of any kind.
 */
export const test = base.extend<{ watched: void }>({
  watched: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      const origin = new URL(baseURL ?? "http://localhost").origin;
      page.on("request", (request) => {
        const url = request.url();
        if (url.startsWith("data:") || url.startsWith("blob:")) return;
        if (new URL(url).origin !== origin) problems.push(`request to another origin: ${url}`);
      });
      page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
      page.on("console", (message) => {
        if (message.type() === "error" && /Content Security Policy/i.test(message.text())) {
          problems.push(`policy violation: ${message.text()}`);
        }
      });
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
  // Screenshots are sharp enough to judge the layout.
  deviceScaleFactor: 2,
});

export { expect };
