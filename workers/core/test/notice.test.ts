/**
 * The public notice page (legal rule N5) and requests that were never handed over (R1).
 */
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { REDISPATCH_AFTER_MS, redispatchPending } from "../src/requests/service.ts";
import { runScheduled } from "../src/scheduled.ts";
import {
  call,
  callUser,
  clearRecords,
  controlApp,
  ORIGIN,
  registerApp,
  testStore,
  userSession,
  waitForReceived,
} from "./support/harness.ts";
import { registerFullApp, release, setUp, submission } from "./support/policy.ts";

const APP = "app-requests";

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerFullApp(APP);
});

test("anybody can read the published privacy notice, and learns where to object", async () => {
  await setUp({ "controller.name": "Example GmbH", "privacy.contact": "privacy@example.org" });
  const page = () => call(`/notice/${APP}`, { protocol: null });
  expect((await page()).status).toBe(404);

  await release(
    APP,
    await submission(
      APP,
      [
        {
          name: "crawl",
          instrument: "legitimate_interest",
          owner: "public",
          text: "## Public profiles\n\n{{ controller.name }} reads <b>public</b> profiles. [More](https://example.org/more) [x](javascript:alert(1))",
        },
        {
          name: "account",
          instrument: "contract",
          text: "## Terms only\n\nNot part of the notice.",
          class: "confidential",
          owner: "organisation",
        },
      ],
      "additive",
    ),
  );
  const response = await page();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(response.headers.get("cache-control")).toContain("public");
  const html = await response.text();
  expect(html).toContain("<h3>Public profiles</h3>");
  expect(html).toContain("Example GmbH reads &lt;b&gt;public&lt;/b&gt; profiles.");
  expect(html).toContain('<a href="https://example.org/more"');
  expect(html).not.toContain("javascript:");
  expect(html).not.toContain("Terms only");
  // The objection path for somebody who is not a user.
  expect(html).toContain("privacy@example.org");
  expect((await call("/notice/no-such-app", { protocol: null })).status).toBe(404);
  expect((await call(`/notice/${APP}?locale=<script>`, { protocol: null })).status).toBe(400);
});

test("a request that was never handed over is handed over again by the scheduled run", async () => {
  await setUp();
  // The app has no endpoints yet: the first hand-over finds nowhere to go.
  await registerApp(APP);
  const session = await userSession({ app: APP, user: "u1" });
  const filed = await callUser<{ request: { id: string } }>("/requests", session, {
    body: { kind: "export" },
  });
  const { id } = filed.body.request;
  await new Promise((resolve) => setTimeout(resolve, 300));
  const store = await testStore();
  expect((await store.getRequest(id))?.status).toBe("pending");

  await registerFullApp(APP);
  const context = { store, queue: env.WEBHOOK_QUEUE, origin: ORIGIN };
  // Not before it has waited a while; then once, and not again right away.
  expect(await redispatchPending({ ...context, now: Date.now() })).toBe(0);
  const later = Date.now() + REDISPATCH_AFTER_MS + 1000;
  expect(await redispatchPending({ ...context, now: later })).toBe(1);
  expect(await redispatchPending({ ...context, now: later + 1000 })).toBe(0);
  const handed = await waitForReceived(APP, (r) => r.path === "/export");
  expect(handed.body).toMatchObject({ request: id });
  // The scheduled job does the same.
  expect((await runScheduled(env, later + 2 * REDISPATCH_AFTER_MS)).requestsChanged).not.toBeNull();
});
