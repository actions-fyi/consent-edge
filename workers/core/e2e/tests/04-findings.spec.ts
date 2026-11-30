import {
  APP,
  PRIVACY_CONTACT,
  SITE,
  admin,
  authoredSite,
  baseline,
  gate,
  latestVersion,
} from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

const seenAt = (): string => new Date().toISOString();

test.describe("admin dashboard: findings and drift", () => {
  test.beforeAll(async () => {
    await baseline();
    await authoredSite();
    // What the middleware of each site saw.
    await gate(
      `/v1/apps/${SITE}/findings`,
      {
        findings: [
          {
            kind: "cookie",
            decision: "unknown",
            name: "_ga",
            where: { path: "/", source: "set_cookie" },
            count: 3,
            seenAt: seenAt(),
          },
          {
            kind: "script",
            decision: "unknown",
            name: "/tag.js",
            host: "cdn.tracker.example",
            where: { path: "/post/1", source: "html" },
            count: 1,
            seenAt: seenAt(),
          },
          {
            kind: "cookie",
            decision: "blocked",
            name: "comment_author_x",
            pattern: "comment_author_*",
            declaration: "comments",
            where: { path: "/", source: "request_cookie" },
            count: 2,
            seenAt: seenAt(),
          },
        ],
      },
      SITE,
    );
    await gate(`/v1/apps/${APP}/findings`, {
      findings: [
        {
          kind: "storage",
          decision: "unknown",
          name: "cart.items",
          where: { path: "/cart", source: "local_storage" },
          count: 4,
          seenAt: seenAt(),
        },
      ],
    });
    await gate(`/v1/apps/${APP}/drift`, {
      reports: [
        {
          kind: "processed_unmapped",
          method: "GET",
          path: "/api/orders",
          declarations: ["newsletter"],
          policyVersion: (await latestVersion()).version.number,
          count: 2,
          seenAt: seenAt(),
        },
      ],
    });
    await gate(
      `/v1/apps/${SITE}/csp-reports`,
      {
        reports: [
          {
            directive: "connect-src",
            host: "beacon.tracker.example",
            page: "/post/1",
            enforced: false,
          },
        ],
        receivedAt: seenAt(),
      },
      SITE,
    );
  });

  test("findings say what was seen, where, how often, and what to do", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/");
    await expect(page.getByTestId("unknown-count")).toHaveText("4");
    await page.getByRole("link", { name: "See findings" }).click();

    const table = page.getByTestId("findings");
    await expect(table.locator("tbody tr")).toHaveCount(5);
    const cookie = table.getByRole("row", { name: /_ga/ });
    await expect(cookie).toContainText("Cookie");
    await expect(cookie).toContainText("Unknown");
    await expect(cookie).toContainText("set by the app's response");
    await expect(cookie).toContainText("3×");
    await expect(cookie).toContainText(`on ${SITE}`);
    await expect(table.getByRole("row", { name: /cdn\.tracker\.example\/tag\.js/ })).toContainText(
      "script tag in the page",
    );
    // A violation the browser reported is a finding too.
    await expect(table.getByRole("row", { name: /beacon\.tracker\.example/ })).toContainText(
      "reported by the browser (CSP)",
    );
    // Blocked means consent was enforced: nothing to add.
    const blocked = table.getByRole("row", { name: /comment_author_x/ });
    await expect(blocked).toContainText("covered by comments");
    await expect(blocked).toContainText("this is consent being enforced");
    await expect(blocked.getByRole("button", { name: /Add/ })).toHaveCount(0);
    // An app that owns its policy changes its own PRIVACY.md.
    const served = table.getByRole("row", { name: /cart\.items/ });
    await expect(served.getByTestId("served-note")).toContainText(
      "Add it to a declaration in the app's own PRIVACY.md",
    );
    await expect(served.getByRole("button", { name: /Add/ })).toHaveCount(0);
    await shot(page, "admin-findings");

    await page.getByLabel("Kind").selectOption("cookie");
    await expect(table.locator("tbody tr")).toHaveCount(2);
    await page.getByLabel("Decision").selectOption("unknown");
    await expect(table.locator("tbody tr")).toHaveCount(1);
    await context.close();
  });

  test("a finding of a site whose policy is written here is added to a declaration", async ({
    browser,
  }) => {
    const before = (await latestVersion(SITE)).version.number;
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/findings");
    await page.getByRole("button", { name: "Add _ga to a declaration" }).click();

    const panel = page.getByTestId("add-to-declaration");
    await expect(panel.getByRole("heading")).toHaveText(`Add _ga to a declaration of ${SITE}`);
    await expect(panel.getByLabel("Pattern for its cookie patterns")).toHaveValue("_ga");
    await panel.getByLabel("Pattern for its cookie patterns").fill("_ga*");
    await panel.getByLabel("Declaration").selectOption("comments");
    await shot(page, "admin-findings-add");
    await panel.getByRole("button", { name: "Add and save as a new version" }).click();

    const done = page.getByTestId("finding-added");
    await expect(done).toContainText(`Version ${before + 1} of ${SITE} waits`);
    await expect(panel).toHaveCount(0);

    // The new version holds the pattern, with the revision the breaking change needs.
    await done.getByRole("link", { name: "Open the version" }).click();
    await expect(page.getByTestId("version-state")).toHaveText("Pending");
    await expect(page.getByTestId("reasons")).toContainText(
      "Cookie pattern added · comments · _ga*",
    );
    await expect(page.getByTestId("rule-violations")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Approve" })).toBeEnabled();
    const latest = await latestVersion(SITE);
    expect(latest.version.source).toBe("authored");
    expect(latest.content).toMatch(/cookies: _ga\*, comment_author_\*/);

    // Dealt with: the finding is dismissed. It comes back if the middleware sees it again.
    await page.goto("/admin/findings");
    await page.getByRole("button", { name: "Dismiss _ga" }).click();
    await expect(page.getByTestId("findings").getByRole("row", { name: /_ga/ })).toHaveCount(0);
    const { findings } = await admin<{ findings: { name?: string }[] }>(`/findings?app=${SITE}`);
    expect(findings.map((finding) => finding.name)).not.toContain("_ga");
    await context.close();
  });

  test("drift and CSP violations are listed with what to do about them", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/findings");
    await page.getByRole("tab", { name: "Drift" }).click();
    const drift = page.getByTestId("drift").locator("tbody tr");
    await expect(drift).toHaveCount(1);
    await expect(drift).toContainText("Processed a declaration the route map does not list");
    await expect(drift).toContainText("GET /api/orders");
    await expect(drift).toContainText("newsletter");
    await expect(drift).toContainText("The app's own PRIVACY.md, or its code, must change");
    await shot(page, "admin-drift");

    await page.getByRole("tab", { name: "CSP violations" }).click();
    const violations = page.getByTestId("csp-violations").locator("tbody tr");
    await expect(violations).toHaveCount(1);
    await expect(violations).toContainText("beacon.tracker.example");
    await expect(violations).toContainText("connect-src");
    await expect(violations).toContainText("Report only");
    await shot(page, "admin-csp-violations");

    await page.getByRole("tab", { name: "Drift" }).click();
    await page.getByRole("button", { name: "Dismiss GET /api/orders" }).click();
    await expect(page.getByText("No drift reported.")).toBeVisible();
    await context.close();
  });
});
