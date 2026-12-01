import type { PolicyVersion } from "@consentedge/schema";
import {
  APP,
  OTHER_ADMIN,
  PRIVACY_CONTACT,
  SITE,
  admin,
  approve,
  asApp,
  authoredSite,
  baseline,
  gate,
  observePolicy,
  privacyCentreLink,
  recordConsent,
  user,
  versionsIn,
} from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";

const USER = "tessa";
const PERSON = `person:${APP}/${USER}`;
const GUIDANCE = "Sign in at Example Analytics and delete your visitor profile.";
const GUIDANCE_LINK = "https://privacy.analytics.example/delete";

interface Requests {
  requests: { id: string; kind: string; status: string; tasks: { total: number; open: number } }[];
}
interface Tasks {
  tasks: { id: string; status: string; task: { ref: string } }[];
  counts: { total: number; open: number };
}

/** A deletion task as the app makes it from a holding at its CRM. */
function task(ref: string, more: Record<string, unknown> = {}) {
  return {
    v: 0,
    app: APP,
    subject: PERSON,
    declaration: "newsletter",
    target: { kind: "host", name: "api.crm.example" },
    ref,
    instructions: "Delete the contact in the CRM by its reference.",
    cause: "withdrawal",
    createdAt: new Date().toISOString(),
    ...more,
  };
}

test.describe("zones, deletion and waiting records", () => {
  let version: PolicyVersion;

  test.beforeAll(async () => {
    await baseline();
    // The shop's policy gets a zone and a deletion rule: product analytics is active in the
    // shop only, and its data at the analytics service is for the user to delete.
    const [inForce] = await versionsIn("in_force");
    const { content } = await admin<{ content: string }>(
      `/apps/${APP}/policy/versions/${inForce?.number ?? 1}`,
    );
    if (inForce === undefined) throw new Error("No policy version is in force");
    // Does nothing that is already done.
    if (content.includes("deletion: host *.analytics.example")) {
      version = inForce;
      return;
    }
    version = await observePolicy(
      content.replace(
        "hosts: *.analytics.example",
        `hosts: *.analytics.example\nzones: /shop/*\ndeletion: host *.analytics.example = user "${GUIDANCE}" ${GUIDANCE_LINK}`,
      ),
    );
    if (version.state === "pending") await approve(version.number);
  });

  test("a policy version shows where each declaration is active and how its data is deleted", async ({
    browser,
  }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${APP}/${version.number}`);
    await expect(page.getByTestId("version-state")).toHaveText("In force");
    // The comparison names both changes with their tiers.
    const reasons = page.getByTestId("reasons");
    await expect(reasons).toContainText(
      "Deletion rule added, removed, or its method changed · product-analytics",
    );
    await expect(reasons).toContainText("Declaration narrowed · product-analytics");

    const facts = page.getByTestId("declaration-facts");
    const analytics = facts.locator('[data-declaration="product-analytics"]');
    await expect(analytics.getByTestId("zones")).toHaveText("/shop/*");
    await expect(analytics.getByTestId("deletion")).toContainText("By the user");
    await expect(analytics.getByTestId("deletion")).toContainText(GUIDANCE);
    await expect(analytics.getByRole("link", { name: GUIDANCE_LINK })).toHaveAttribute(
      "href",
      GUIDANCE_LINK,
    );
    const account = facts.locator('[data-declaration="account"]');
    await expect(account.getByTestId("zones")).toHaveText("the whole site");
    await expect(account.getByTestId("deletion")).toHaveText("no rule");
    await shot(page, "admin-policy-declarations");
    await context.close();
  });

  test("zones and deletion rules are written in the editor's form", async ({ browser }) => {
    await authoredSite();
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${SITE}/edit`);
    await page.getByRole("button", { name: "Edit declaration comments" }).click();
    const form = page.getByTestId("declaration-form");
    await form.getByLabel("Zones", { exact: true }).fill("blog");
    // What the format does not allow is named with its attribute.
    await expect(form.getByTestId("declaration-issues")).toContainText("(zones)");
    await form.getByLabel("Zones", { exact: true }).fill("/blog/*, /archive/*");

    await form.getByRole("button", { name: "Add a deletion rule" }).click();
    const rule = form.getByTestId("deletion-row");
    await rule.getByLabel("Target").selectOption("store");
    await rule.getByLabel("Pattern", { exact: true }).fill("comment-archive");
    await expect(rule.getByLabel("Who deletes")).toHaveValue("manual");
    await rule.getByLabel("Instructions for the privacy contact").fill('Purge the "archive" row.');
    await expect(form.getByTestId("declaration-issues")).toContainText("(deletion)");
    await rule.getByLabel("Instructions for the privacy contact").fill("Purge the archive row.");
    await expect(form.getByText("The policy is valid with this declaration.")).toBeVisible();
    await shot(page, "admin-editor-deletion");
    await form.getByRole("button", { name: "Apply to the policy" }).click();

    // The form wrote the text; both say the same.
    const source = page.getByRole("textbox", { name: "PRIVACY.md" });
    await expect(source).toHaveValue(/zones: \/archive\/\*, \/blog\/\*/);
    await expect(source).toHaveValue(
      /deletion: store comment-archive = manual "Purge the archive row\."/,
    );
    // The comparison with the version in force names the change while it is written.
    await expect(page.getByTestId("reasons")).toContainText(
      "Deletion rule added, removed, or its method changed · comments",
    );
    await page.getByRole("button", { name: "Save as a new version" }).click();
    await expect(page.getByTestId("version-state")).toHaveText("Pending");
    const comments = page.getByTestId("declaration-facts").locator('[data-declaration="comments"]');
    await expect(comments.getByTestId("zones")).toHaveText("/archive/*, /blog/*");
    await expect(comments.getByTestId("deletion")).toContainText("By the privacy contact");
    await expect(comments.getByTestId("deletion")).toContainText("Purge the archive row.");
    await context.close();
  });

  test("the portal shows a declaration's zones, and tells the user what is left to do after a withdrawal", async ({
    page,
  }) => {
    await recordConsent(PERSON, ["product-analytics", "newsletter"]);
    await page.goto(await privacyCentreLink(USER));
    const card = page.locator('[data-declaration="product-analytics"]');
    await expect(card.getByTestId("choice-zones")).toHaveText(
      "Used only on these parts of the site: /shop/*",
    );
    await expect(
      page.locator('[data-declaration="newsletter"]').getByTestId("choice-zones"),
    ).toHaveCount(0);
    const toggle = card.getByRole("switch", { name: "Allow: Product analytics" });
    await expect(toggle).toBeChecked();
    await expect(card.getByTestId("deletion-guidance")).toHaveCount(0);

    await toggle.click();
    await expect(toggle).not.toBeChecked();
    const guidance = card.getByTestId("deletion-guidance");
    await expect(guidance).toContainText("Something is left for you to do");
    await expect(guidance).toContainText(GUIDANCE);
    await expect(guidance.getByRole("link", { name: "Open the page" })).toHaveAttribute(
      "href",
      GUIDANCE_LINK,
    );
    await shot(page, "portal-guidance");
  });

  test("an erasure waits for its deletion tasks; the privacy contact marks them done", async ({
    browser,
    page,
  }) => {
    // The user asks for erasure, and core hands the request to the app.
    const filed = await user<{ request: { id: string } }>(USER, "/requests", {
      body: { kind: "erasure" },
    });
    const { id } = filed.request;
    await expect
      .poll(async () => (await user<Requests>(USER, "/requests")).requests[0]?.status, {
        timeout: 20_000,
      })
      .toBe("in_progress");
    // The app deleted what it could itself. One contact at the CRM is left for a person, and a
    // second task comes from an earlier withdrawal.
    await asApp(`/v1/apps/${APP}/deletion-tasks`, {
      tasks: [task("contact-8841", { cause: "erasure", request: id }), task("contact-7310")],
    });
    const reported = await asApp<{ status: string; openTasks: number }>(
      `/v1/requests/${id}/status`,
      { id: `job-${id}`, kind: "erasure", status: "completed", tasks: 1 },
    );
    expect(reported).toMatchObject({ status: "in_progress", openTasks: 1 });

    // The user sees that the request is not complete yet, and what is theirs to do.
    await page.goto(await privacyCentreLink(USER, { path: "/requests" }));
    const item = page.getByTestId("requests").getByRole("listitem").first();
    await expect(item).toContainText("In progress");
    await expect(item.getByTestId("request-tasks")).toHaveText(
      "Manual deletion steps still open: 1. Your request is completed when they are done.",
    );
    await expect(item.getByTestId("deletion-guidance")).toContainText(GUIDANCE);

    // Another administrator sees the tasks and cannot decide.
    const other = await adminContext(browser, OTHER_ADMIN);
    const watching = await other.newPage();
    await watching.goto("/admin/tasks");
    await expect(watching.getByTestId("tasks").locator("tbody tr")).toHaveCount(2);
    await expect(watching.getByRole("button", { name: "Mark as done" }).first()).toBeDisabled();
    await expect(watching.getByTestId("tasks-not-contact")).toBeVisible();
    await other.close();

    // The privacy contact sees them on the overview and in the list.
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const adminPage = await context.newPage();
    await adminPage.goto("/admin/");
    await expect(adminPage.getByTestId("tasks-open")).toHaveText("2");
    await adminPage.getByRole("link", { name: "See deletion tasks" }).click();
    await expect(
      adminPage.getByRole("heading", { name: "Deletion tasks", level: 1 }),
    ).toBeVisible();
    await expect(adminPage.getByTestId("task-counts")).toContainText("2 of 2 tasks open");
    const row = adminPage.getByTestId("tasks").locator("tbody tr", { hasText: "contact-8841" });
    await expect(row).toContainText("api.crm.example");
    await expect(row).toContainText("Delete the contact in the CRM by its reference.");
    await expect(row).toContainText("Erasure request");
    await expect(row).toContainText(PERSON);
    await shot(adminPage, "admin-tasks");

    // The request list says what the erasure waits for.
    await adminPage.goto("/admin/requests");
    const request = adminPage.locator(`tr[data-request="${id}"]`);
    await expect(request.getByTestId("request-tasks")).toHaveText("Deletion tasks: 1 of 1 open");
    // Completing by hand does not get around the open task.
    await request.getByRole("button", { name: "Mark as completed" }).click();
    await adminPage
      .getByRole("alertdialog")
      .getByRole("button", { name: "Mark as completed" })
      .click();
    await expect(request).toContainText("With the app");
    expect((await user<Requests>(USER, "/requests")).requests[0]?.status).toBe("in_progress");

    // Marking the task done asks first, and completes the erasure.
    await adminPage.goto("/admin/tasks");
    await row.getByRole("button", { name: "Mark as done" }).click();
    const dialog = adminPage.getByRole("alertdialog");
    await expect(dialog).toContainText("Is the data deleted at the target?");
    await dialog.getByRole("button", { name: "Mark as done" }).click();
    await expect(adminPage.getByTestId("task-counts")).toContainText("1 of 2 tasks open");
    await expect(adminPage.getByTestId("tasks").locator("tbody tr")).toHaveCount(1);
    await adminPage.getByLabel("Status").selectOption("done");
    const done = adminPage.getByTestId("tasks").locator("tbody tr");
    await expect(done).toHaveCount(1);
    await expect(done).toContainText("Done");
    await expect(done).toContainText(PRIVACY_CONTACT);
    await expect(done.getByRole("button", { name: "Mark as done" })).toHaveCount(0);

    const after = await user<Requests>(USER, "/requests");
    expect(after.requests[0]).toMatchObject({ status: "completed", tasks: { total: 1, open: 0 } });
    // The app reads what was marked done, to drop its holding.
    const caughtUp = await asApp<Tasks>(`/v1/apps/${APP}/deletion-tasks?status=done`);
    expect(caughtUp.tasks.map((entry) => entry.task.ref)).toEqual(["contact-8841"]);
    // The portal holds its session in memory: the list is read again by coming back to it.
    await page.getByRole("link", { name: "History" }).click();
    await page.getByRole("link", { name: "Your data" }).click();
    await expect(item).toContainText("Completed");
    await expect(item.getByTestId("request-tasks")).toHaveCount(0);
    await context.close();
  });

  test("the overview shows how many records wait for delivery, and since when", async ({
    browser,
  }) => {
    const since = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await gate(`/v1/apps/${APP}/waiting`, {
      waiting: 3,
      since,
      reportedAt: new Date().toISOString(),
    });
    await asApp(`/v1/apps/${APP}/waiting`, {
      waiting: 0,
      since: null,
      reportedAt: new Date().toISOString(),
    });
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/");
    const card = page.getByTestId("waiting");
    await expect(card.getByTestId("waiting-count")).toHaveText("3");
    await expect(card).toContainText("records are held for retry");
    await expect(card.getByTestId("waiting-since")).toContainText("The oldest waits since");
    await expect(card.locator('tr[data-source="core"] td').first()).toHaveText("0");
    await expect(card.locator(`tr[data-source="gate"][data-app="${APP}"] td`).first()).toHaveText(
      "3",
    );
    await expect(card.locator(`tr[data-source="app"][data-app="${APP}"] td`).first()).toHaveText(
      "0",
    );
    await shot(page, "admin-overview-waiting");
    await context.close();
  });
});
