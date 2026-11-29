import {
  APP,
  DECLARED,
  OTHER_ADMIN,
  PRIVACY_CONTACT,
  admin,
  baseline,
  submitManifest,
  versionsIn,
  type Declared,
} from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

/** The second submission: the newsletter is shared with one more recipient, a breaking change. */
const CHANGED: readonly Declared[] = DECLARED.map((purpose) =>
  purpose.name === "newsletter"
    ? Object.assign(structuredClone(purpose), {
        text: "## Newsletter\n\nOnce a month we send you news about **new products** and offers from our partners. We use your email address for this and nothing else.",
        recipients: ["mailer.example", "crm.example"],
        revision: 2,
      })
    : purpose,
);

let pending: string[] = [];

test.describe("admin dashboard: policy versions", () => {
  test.beforeAll(async () => {
    await baseline();
    await submitManifest(CHANGED, "breaking", { commit: "9be01d7" });
    pending = (await versionsIn("pending")).map((version) => version.id);
  });

  test("an administrator who is not the privacy contact can read but not decide", async ({
    browser,
  }) => {
    const context = await adminContext(browser, OTHER_ADMIN);
    const page = await context.newPage();
    await page.goto("/admin/policy");
    await page.getByRole("link", { name: "Privacy notice" }).first().click();
    await expect(page.getByTestId("version-state")).toHaveText("Pending");
    await expect(page.getByRole("button", { name: "Approve" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Reject" })).toBeDisabled();
    await expect(page.getByText(`Only the privacy contact (${PRIVACY_CONTACT})`)).toBeVisible();
    await context.close();
  });

  test("the privacy contact reads the diff and approves a pending version", async ({ browser }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/");
    expect(pending.length).toBeGreaterThan(0);
    await expect(page.getByTestId("pending-count")).toHaveText(String(pending.length));

    await page.getByRole("link", { name: "Review policy versions" }).click();
    await expect(page.getByRole("tab", { name: "Pending" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await shot(page, "admin-policy-versions");
    // The deployment has two languages; this is the English one.
    await page
      .getByRole("row", { name: /Privacy notice.*en · EU/ })
      .getByRole("link", { name: "Privacy notice" })
      .click();

    // What it is: tier, and why.
    await expect(page.getByRole("heading", { level: 1 })).toContainText(`Privacy notice of ${APP}`);
    await expect(page.getByTestId("version-state")).toHaveText("Pending");
    await expect(page.getByText("Declared tier: Breaking.")).toBeVisible();
    const reasons = page.getByTestId("reasons");
    await expect(reasons).toContainText("Recipient added");
    await expect(reasons).toContainText("crm.example");
    await expect(reasons).toContainText("Revision raised");

    // The text against the published version: one section changed, word by word.
    await expect(page.getByTestId("diff-summary")).toContainText("Sections changed: 1.");
    const changed = page.locator('[data-kind="changed"]');
    await expect(changed).toHaveCount(1);
    await expect(changed.locator("ins").last()).toContainText("and offers from our partners.");
    await expect(changed.locator("del").first()).toBeVisible();
    await expect(page.locator('[data-kind="unchanged"]')).toHaveCount(0);
    await page.getByLabel("Also show unchanged sections").check();
    await expect(page.locator('[data-kind="unchanged"]').first()).toBeVisible();
    await page.getByLabel("Also show unchanged sections").uncheck();
    await shot(page, "admin-policy-version-review");

    // Approving asks once, then it is done.
    await page.getByRole("button", { name: "Approve" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Approve this version?");
    await shot(page, "admin-policy-version-approve-dialog");
    await dialog.getByRole("button", { name: "Approve" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("version-state")).toHaveText("Approved");
    await expect(page.getByText(`by ${PRIVACY_CONTACT} on`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

    const { policyVersions } = await admin<{
      policyVersions: { approvedBy: string; version: { document: string; locale: string } }[];
    }>(`/policy-versions?app=${APP}&state=approved`);
    expect(policyVersions.map((version) => version.version)).toEqual([
      expect.objectContaining({ document: "privacy_notice", locale: "en" }),
    ]);
    expect(policyVersions[0]?.approvedBy).toBe(PRIVACY_CONTACT);
    const publishedBefore = (await versionsIn("published")).length;

    // One version of a submission does not come into force alone: the others still await a
    // decision, and the manifest they describe belongs to all of them.
    await page.getByRole("link", { name: "All policy versions" }).click();
    await page.getByRole("button", { name: "Publish what is due" }).click();
    await expect(page.getByText("Published now: 0.")).toBeVisible();
    expect(await versionsIn("published")).toHaveLength(publishedBefore);

    // Once the privacy contact has approved the rest, publishing brings all of it into force.
    const rest = await versionsIn("pending");
    expect(rest).toHaveLength(pending.length - 1);
    for (const version of rest) {
      await admin(`/policy-versions/${encodeURIComponent(version.id)}/approve`, { method: "POST" });
    }
    await page.getByRole("button", { name: "Publish what is due" }).click();
    await expect(page.getByText(`Published now: ${pending.length}.`)).toBeVisible();
    await page.getByRole("tab", { name: "Published" }).click();
    await expect(page.locator("tbody tr")).toHaveCount(publishedBefore + pending.length);
    expect(await versionsIn("approved")).toEqual([]);
    await context.close();
  });

  test("the privacy contact can reject a pending version, and with it the submission", async ({
    browser,
  }) => {
    // A further change, which the privacy contact turns down.
    const turnedDown = await submitManifest(
      CHANGED.map((purpose) =>
        purpose.name === "newsletter"
          ? Object.assign(structuredClone(purpose), { text: `${purpose.text} Twice a month.` })
          : purpose,
      ),
      "editorial",
      { commit: "c0ffee1" },
    );
    expect(turnedDown.length).toBeGreaterThan(1);
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${encodeURIComponent(turnedDown[0] ?? "")}`);
    await page.getByRole("button", { name: "Reject" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Reject" }).click();
    await expect(page.getByTestId("version-state")).toHaveText("Rejected");
    // What awaited a decision with it is rejected as well: nothing of the change is left open.
    expect(await versionsIn("pending")).toEqual([]);
    expect((await versionsIn("rejected")).map((version) => version.id)).toEqual(
      expect.arrayContaining(turnedDown),
    );
    await context.close();
  });
});
