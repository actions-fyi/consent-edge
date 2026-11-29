import { defineConfig, devices } from "@playwright/test";
import { CORE_ORIGIN } from "./e2e/support/ports.ts";

/**
 * End-to-end tests of the two dashboards against the Worker running locally with real bindings
 * (`node e2e/server.ts`). The tests share one database and build on each other, so they run in
 * one worker, in file order.
 */
export default defineConfig({
  testDir: "e2e/tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 30_000,
  use: {
    baseURL: CORE_ORIGIN,
    trace: "off",
    colorScheme: "light",
    locale: "en-GB",
    timezoneId: "Europe/Berlin",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node e2e/server.ts",
    url: `${CORE_ORIGIN}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
