import {
  PRIVACY_CONTACT,
  SITE,
  admin,
  completeSetup,
  latestVersion,
  versionsIn,
} from "../support/api.ts";
import { adminContext, expect, shot, test } from "../support/fixtures.ts";
import { STUB_ORIGIN } from "../support/ports.ts";

interface AppAnswer {
  app: {
    gateOrigin: string | null;
    validity: string;
    askAgainLead: string;
    cspMode: string;
    regionRules: string[] | null;
    variables: Record<string, string>;
  };
}

test.describe("admin dashboard: a site without the SDK", () => {
  test.beforeAll(async () => {
    await completeSetup();
  });

  test("a site is registered with its middleware, validity, CSP mode and regional rules", async ({
    browser,
  }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto("/admin/apps");
    await page.getByRole("link", { name: "Register a site" }).click();
    await page.getByLabel("Site ID").fill(SITE);

    // An address that is not https is refused by core, and the form says so.
    await page.getByLabel("Key set URL").fill("http://blog.example/keys");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toContainText("The input was not accepted.");

    await page.getByLabel("Key set URL").fill(`${STUB_ORIGIN}/apps/${SITE}/.well-known/jwks.json`);
    await page.getByLabel("Middleware origin").fill(STUB_ORIGIN);
    await page.getByLabel("Consent validity").fill("P6M");
    await expect(page.getByText("Now: 6 months.")).toBeVisible();
    // The second period: from when the visitor is asked again. It is shorter than the validity.
    const lead = page.getByLabel("Ask again before expiry");
    await expect(lead).toHaveValue("P90D");
    await lead.fill("P1Y");
    await expect(page.getByTestId("periods-issue")).toContainText("shorter than the validity");
    await lead.fill("P30D");
    await expect(page.getByTestId("periods-issue")).toHaveCount(0);
    await expect(page.getByText("Now: 30 days.")).toBeVisible();
    await expect(page.getByLabel("Content-Security-Policy")).toHaveValue("report-only");
    await expect(page.getByText("blocks nothing. Start here.")).toBeVisible();

    // The regional rules come with where they apply, their sources and their review status.
    const rules = page.getByTestId("region-rules");
    await expect(rules.locator("tbody tr").first()).toBeVisible();
    expect(await rules.locator("tbody tr").count()).toBeGreaterThan(2);
    await expect(rules.getByText(/^(Reviewed|Not reviewed)$/).first()).toBeVisible();
    await expect(rules.getByRole("link").first()).toHaveAttribute("href", /^https:\/\//);
    await expect(page.getByText(/Generated from @c15t\/schema/)).toBeVisible();
    await page.getByLabel("Only the rules ticked below").check();
    const boxes = rules.getByRole("checkbox");
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await page.getByRole("button", { name: "Add a variable" }).click();
    await page.getByLabel("Variable", { exact: true }).fill("controller.name");
    await page.getByLabel("Value of controller.name").fill("Acme Blog");
    await shot(page, "admin-site-new");
    await page.getByRole("button", { name: "Save" }).click();

    await expect(page.getByRole("heading", { name: `Edit site ${SITE}`, level: 1 })).toBeVisible();
    await expect(page.getByTestId("app-in-force")).toHaveText("none");
    const { app } = await admin<AppAnswer>(`/apps/${SITE}`);
    expect(app.gateOrigin).toBe(STUB_ORIGIN);
    expect(app.validity).toBe("P6M");
    expect(app.askAgainLead).toBe("P30D");
    expect(app.cspMode).toBe("report-only");
    expect(app.regionRules).toHaveLength(2);
    expect(app.variables).toEqual({ "controller.name": "Acme Blog" });

    // Switching to enforcing is one setting; the record is replaced as a whole and stays whole.
    await page.getByLabel("Content-Security-Policy").selectOption("enforce");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    const saved = (await admin<AppAnswer>(`/apps/${SITE}`)).app;
    expect(saved).toMatchObject({
      cspMode: "enforce",
      validity: "P6M",
      askAgainLead: "P30D",
      gateOrigin: STUB_ORIGIN,
    });
    expect(saved.regionRules).toEqual(app.regionRules);
    await shot(page, "admin-site-edit");

    await page.goto("/admin/apps");
    await expect(page.getByRole("row", { name: new RegExp(SITE) })).toContainText("Enforce");
    await expect(page.getByRole("row", { name: new RegExp(SITE) })).toContainText("2 chosen");
    await shot(page, "admin-sites");
    await context.close();
  });

  test("its policy is written in the editor, with a form for the declarations", async ({
    browser,
  }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/apps/${SITE}`);
    await page.getByRole("link", { name: "Write the policy" }).click();
    await expect(page.getByRole("heading", { name: `Policy of ${SITE}`, level: 1 })).toBeVisible();
    await expect(page.getByTestId("editor-base")).toContainText("no policy yet");

    // A starting point is filled in, and it is valid.
    const source = page.getByRole("textbox", { name: "PRIVACY.md" });
    await expect(source).toHaveValue(new RegExp(`app: ${SITE}`));
    const validation = page.getByTestId("validation");
    await expect(validation).toContainText("The policy is valid. Declarations: 1.");

    // Validation is live, with the line of each issue from the schema package's parser.
    const valid = await source.inputValue();
    await source.fill(valid.replace("owner: person", "owner: nobody\ncolour: blue"));
    await expect(validation).toContainText("Issues: 2");
    const issues = page.getByTestId("issues").getByRole("listitem");
    await expect(issues.nth(0)).toContainText("Line 13");
    await expect(issues.nth(0)).toContainText("invalid_value");
    await expect(issues.nth(1)).toContainText("Line 14");
    await expect(issues.nth(1)).toContainText("unknown_attribute");
    await expect(page.locator(".editor-lines .flagged")).toHaveText(["13", "14"]);
    await expect(
      page.getByText("The form is available once the text has no issues."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save as a new version" })).toBeDisabled();
    await shot(page, "admin-editor-issues");
    // An issue leads to its line.
    await issues.nth(1).getByRole("button", { name: "Line 14" }).click();
    expect(
      await source.evaluate((area: HTMLTextAreaElement) =>
        area.value.slice(area.selectionStart, area.selectionEnd),
      ),
    ).toBe("colour: blue");
    await source.fill(valid);
    await expect(validation).toContainText("The policy is valid.");

    // A declaration is added through the form: attributes, patterns, and the text block.
    await page.getByRole("button", { name: "Add a declaration" }).click();
    const form = page.getByTestId("declaration-form");
    await form.getByLabel("ID", { exact: true }).fill("comments");
    await form.getByLabel("Category").selectOption("functionality");
    await form.getByLabel("Cookie patterns").fill("comment**author");
    await form.getByLabel("Storage patterns").fill("comments.draft.*");
    await form.getByLabel("Script patterns").fill("cdn.comments.example/embed.js");
    await form.getByLabel("Host patterns").fill("*.comments.example");
    await form.getByLabel("Jurisdiction").fill("EU, US-CA");
    await form.getByLabel("Depends on").fill("operation");
    await form.getByLabel("Retention").fill("P1Y");
    await form.getByRole("button", { name: "Add a data item" }).click();
    await form.getByRole("textbox", { name: "Data item" }).fill("comment.author_name");
    await form.getByLabel("collect").check();
    await form.getByLabel("store").check();
    await form
      .getByLabel("Text block")
      .fill("## Comments\n\nWe remember your name for the comment form.");

    // What the format does not allow is named with its line and its attribute, as you type.
    const problems = form.getByTestId("declaration-issues");
    await expect(problems).toContainText("Issues: 1");
    await expect(problems).toContainText("(cookies)");
    await expect(problems).toContainText(/Line \d+/);
    await expect(form.getByLabel("Cookie patterns")).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByRole("button", { name: "Add to the policy" })).toBeDisabled();
    await shot(page, "admin-editor-form");
    await form.getByLabel("Cookie patterns").fill("comment_author_*");
    await expect(form.getByText("The policy is valid with this declaration.")).toBeVisible();
    await form.getByRole("button", { name: "Add to the policy" }).click();

    // The form wrote the text; both say the same.
    await expect(source).toHaveValue(/id: comments/);
    await expect(source).toHaveValue(/cookies: comment_author_\*/);
    await expect(source).toHaveValue(/scripts: cdn\.comments\.example\/embed\.js/);
    await expect(source).toHaveValue(/data: comment\.author_name = collect, store/);
    await expect(validation).toContainText("Declarations: 2.");
    const table = page.getByTestId("declarations");
    await expect(table.getByRole("row", { name: /comments/ })).toContainText("Functionality");
    await expect(page.getByText("No version is in force: this would be the first.")).toBeVisible();
    await shot(page, "admin-editor");

    await page.getByRole("button", { name: "Save as a new version" }).click();
    await expect(
      page.getByRole("heading", { name: `Version 1 of ${SITE}`, level: 1 }),
    ).toBeVisible();
    await expect(page.getByTestId("version-state")).toHaveText("Pending");
    await expect(page.getByText("Written here")).toBeVisible();

    // The site's own value is offered where it has one, the deployment's otherwise.
    await expect(page.getByLabel("controller.name")).toHaveValue("Acme Blog");
    await expect(page.getByLabel("controller.email")).toHaveValue("privacy@example.org");
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("version-state")).toHaveText("In force");
    const [inForce] = await versionsIn("in_force", SITE);
    expect(inForce?.source).toBe("authored");
    expect(inForce?.declarations.map((entry) => entry.id)).toEqual(["comments", "operation"]);
    await context.close();
  });

  test("a change is compared with the version in force while it is written", async ({
    browser,
  }) => {
    const context = await adminContext(browser, PRIVACY_CONTACT);
    const page = await context.newPage();
    await page.goto(`/admin/policy/${SITE}/edit`);
    await expect(page.getByTestId("editor-base")).toContainText("Started from version 1.");
    await expect(page.getByText("The text is the version in force.")).toBeVisible();

    await page.getByRole("button", { name: "Edit declaration comments" }).click();
    const form = page.getByTestId("declaration-form");
    await expect(form.getByLabel("Cookie patterns")).toHaveValue("comment_author_*");
    await form.getByLabel("Cookie patterns").fill("comment_author_*, comment_email_*");
    await form.getByRole("button", { name: "Apply to the policy" }).click();

    // One more cookie in an optional declaration is breaking, and needs its revision raised.
    await expect(page.getByTestId("editor-tier")).toHaveText("Breaking");
    await expect(page.getByTestId("rule-violations")).toContainText(
      "A breaking change needs the declaration's revision raised",
    );
    await shot(page, "admin-editor-compare");
    await page.getByRole("button", { name: "Set the revisions this change needs" }).click();
    await expect(page.getByTestId("rule-violations")).toHaveCount(0);
    await expect(page.getByTestId("reasons")).toContainText("Revision raised · comments");
    await expect(page.getByTestId("ask-again")).toContainText("comments");
    await expect(page.getByRole("textbox", { name: "PRIVACY.md" })).toHaveValue(
      /id: comments\nrevision: 2/,
    );

    await page.getByRole("button", { name: "Save as a new version" }).click();
    await expect(
      page.getByRole("heading", { name: `Version 2 of ${SITE}`, level: 1 }),
    ).toBeVisible();
    await expect(page.getByTestId("version-tier")).toHaveText("Breaking");
    await expect(page.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect((await latestVersion(SITE)).content).toContain("comment_email_*");

    // Saving the same text again creates nothing.
    await page.goto(`/admin/policy/${SITE}/edit`);
    await expect(page.getByTestId("editor-base")).toContainText("Started from version 2.");
    await page.getByRole("button", { name: "Save as a new version" }).click();
    await expect(page.getByRole("status").filter({ hasText: "already version 2" })).toBeVisible();
    await context.close();
  });
});
