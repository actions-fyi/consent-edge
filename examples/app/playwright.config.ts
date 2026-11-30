import { defineConfig, devices } from "@playwright/test";
import { SITE_ORIGIN } from "./e2e/support/ports.ts";

/**
 * End-to-end tests of the example app behind the real middleware and the real core
 * (`node e2e/server.ts`), in Chromium. The three Workers share their state and the tests build
 * on each other, so they run in one worker, in file order.
 */
export default defineConfig({
  testDir: "e2e/tests",
  globalSetup: "./e2e/support/setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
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
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
