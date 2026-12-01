import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { SITE_ORIGIN } from "../support/ports.ts";
import { findingOf, html, ON_CONSENT_PAGE, pages, POLICY_PATH } from "../support/site.ts";

/** Answers the consent page a fresh visitor gets, with the named button. */
async function answer(page: Page, name: string): Promise<void> {
  await page.goto("/");
  await expect(page).toHaveURL(ON_CONSENT_PAGE);
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
}

/**
 * The names of the browser's cookies, without the middleware's short-lived note of who is signed
 * in (the identity cookie, which names nobody for a visitor).
 */
const cookieNames = async (context: BrowserContext): Promise<string[]> =>
  (await context.cookies())
    .map((cookie) => cookie.name)
    .filter((name) => name !== "consentedge-identity")
    .toSorted();

const stored = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));

test("a script's undeclared cookie and storage key are blocked and reported", async ({
  page,
  context,
}) => {
  await pages({ "/": html("<h1>Home</h1>") });
  await answer(page, "Only required");

  await pages({
    "/shop": html(`<h1>Shop</h1>
<script>
  document.cookie = "tracker_e2e=1; path=/";
  document.cookie = "_perf_id=1; path=/";
  document.cookie = "theme=dark; path=/";
  localStorage.setItem("evil_e2e", "1");
  localStorage["perf.visits"] = "1";
  localStorage.setItem("ui.mode", "compact");
  document.documentElement.dataset.ran = "yes";
</script>
<script src="https://cdn.analytics.example/tag/e2e.js"></script>
<script src="https://undeclared.example/e2e.js"></script>`),
  });
  await page.goto("/shop");
  // The app's own inline script ran.
  await expect(page.locator("html")).toHaveAttribute("data-ran", "yes");

  // Only the cookie and the key of a declaration the visitor is entitled to were written.
  expect(await page.evaluate(() => document.cookie)).toBe("theme=dark");
  expect(await cookieNames(context)).toEqual(["consentedge", "theme"]);
  expect(await stored(page)).toEqual({ "ui.mode": "compact" });

  // Script tags no consented declaration permits are not in the page.
  expect(
    await page
      .locator("script[src]")
      .evaluateAll((scripts) => scripts.map((script) => script.getAttribute("src"))),
  ).toEqual(["/.well-known/consentedge/gate.js"]);

  // The permanent links to the policy and to the privacy portal are on the page.
  const links = page.locator('[data-consentedge="links"]');
  await expect(links.getByRole("link", { name: "Privacy policy" })).toHaveAttribute(
    "href",
    POLICY_PATH,
  );
  await expect(links.getByRole("link", { name: "Privacy portal" })).toBeVisible();

  // Every violation is reported to core, by name and never by value.
  const where = { path: "/shop", source: "document_cookie" };
  expect(
    await findingOf((finding) => finding.kind === "cookie" && finding.name === "tracker_e2e"),
  ).toMatchObject({ decision: "unknown", where });
  expect(
    await findingOf(
      (finding) => finding.name === "_perf_id" && finding.where.source === "document_cookie",
    ),
  ).toMatchObject({
    kind: "cookie",
    decision: "blocked",
    declaration: "performance-tracking",
    pattern: "_perf_*",
    where,
  });
  expect(
    await findingOf((finding) => finding.kind === "storage" && finding.name === "evil_e2e"),
  ).toMatchObject({ decision: "unknown", where: { path: "/shop", source: "local_storage" } });
  expect(
    await findingOf((finding) => finding.kind === "storage" && finding.name === "perf.visits"),
  ).toMatchObject({ decision: "blocked", declaration: "performance-tracking" });
  expect(
    await findingOf(
      (finding) => finding.kind === "script" && finding.host === "undeclared.example",
    ),
  ).toMatchObject({ decision: "unknown", where: { path: "/shop", source: "html" } });
  expect(
    await findingOf(
      (finding) => finding.kind === "script" && finding.host === "cdn.analytics.example",
    ),
  ).toMatchObject({ decision: "blocked", declaration: "performance-tracking" });
});

test("a withdrawn declaration's cookies and storage keys are expired", async ({
  page,
  context,
}) => {
  await pages({ "/": html("<h1>Home</h1>") });
  await answer(page, "Allow all");

  // With consent the same writes go through.
  await pages({
    "/measured": html(`<h1>Measured</h1>
<script>
  document.cookie = "_perf_id=1; path=/";
  document.cookie = "theme=dark; path=/";
  localStorage.setItem("perf.visits", "1");
  localStorage.setItem("ui.mode", "compact");
</script>`),
    "/plain": html("<h1>Plain</h1>"),
    "/plain/deeper": html("<h1>Deeper</h1>"),
  });
  await page.goto("/measured");
  expect(await cookieNames(context)).toEqual(["_perf_id", "consentedge", "theme"]);
  expect(await stored(page)).toEqual({ "perf.visits": "1", "ui.mode": "compact" });

  // The visitor withdraws on the policy page.
  await page.goto(POLICY_PATH);
  const row = page.locator('li[data-declaration="performance-tracking"]');
  await expect(row).toHaveAttribute("data-choice", "granted");
  await row.getByRole("button", { name: "Withdraw" }).click();
  // The page that follows says what is left for the visitor to do: the policy's guidance for
  // the withdrawn declaration.
  await expect(page).toHaveURL(`${SITE_ORIGIN}${POLICY_PATH}?withdrawn=performance-tracking`);
  await expect(row).toHaveAttribute("data-choice", "withdrawn");
  const guidance = page.locator("#guidance");
  await expect(guidance).toContainText(
    "Sign in at the analytics provider and delete your profile.",
  );
  await expect(guidance.getByRole("link", { name: "Open" })).toHaveAttribute(
    "href",
    "https://privacy.analytics.example/delete",
  );

  // The cookie went with the answer to the withdrawal; the others stay.
  expect(await cookieNames(context)).toEqual(["consentedge", "theme"]);

  // On the next page the page script removes the storage key.
  await page.goto("/plain");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Plain");
  expect(await stored(page)).toEqual({ "ui.mode": "compact" });

  // A cookie of the declaration on a deeper path, which a response cannot see, goes there too.
  await context.addCookies([
    { name: "_perf_late", value: "1", domain: "localhost", path: "/plain/deeper" },
  ]);
  expect(await cookieNames(context)).toContain("_perf_late");
  await page.goto("/plain/deeper");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Deeper");
  expect(await cookieNames(context)).toEqual(["consentedge", "theme"]);

  // And the declaration's writes are refused again.
  await page.goto("/measured");
  expect(await cookieNames(context)).toEqual(["consentedge", "theme"]);
  expect(await stored(page)).toEqual({ "ui.mode": "compact" });
});
