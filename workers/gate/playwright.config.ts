import { defineConfig, devices } from "@playwright/test";
import { SITE_ORIGIN } from "./e2e/support/ports.ts";

/**
 * End-to-end tests of the consent page and the page script in a browser, against the middleware
 * running locally in front of a test origin and a double of core (`node e2e/server.ts`). The
 * three share their state, so the tests run in one worker, in file order.
 */
export default defineConfig({
  testDir: "e2e/tests",
  globalSetup: "./e2e/support/setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 30_000,
  use: {
    baseURL: SITE_ORIGIN,
    trace: "off",
    colorScheme: "light",
    locale: "en-GB",
    timezoneId: "Europe/Berlin",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node e2e/server.ts",
    url: `${SITE_ORIGIN}/.well-known/consentedge/gate-jwks.json`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
