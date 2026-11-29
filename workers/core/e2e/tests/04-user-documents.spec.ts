import { privacyCentreLink, user } from "../support/api.ts";
import { expect, shot, test } from "../support/fixtures.ts";

interface Records {
  events: { type: string; document?: string }[];
}

test.describe("user dashboard: documents", () => {
  test("the privacy notice is shown, never agreed to", async ({ page }) => {
    await page.goto(await privacyCentreLink("grace"));
    await page.getByRole("link", { name: "Documents" }).first().click();
    await expect(page.getByRole("heading", { name: "Documents", level: 1 })).toBeVisible();
    await shot(page, "user-documents");
    await page.getByRole("link", { name: "Privacy notice" }).click();
    await expect(page.getByRole("heading", { name: "Privacy notice", level: 1 })).toBeVisible();

    // Readable in full, and nothing to agree to.
    await expect(page.getByRole("heading", { name: "Newsletter", level: 2 })).toBeVisible();
    await expect(page.getByTestId("notice-info")).toContainText("there is nothing to accept");
    await expect(page.getByRole("button", { name: /accept|agree/i })).toHaveCount(0);
    await expect(page.getByRole("checkbox")).toHaveCount(0);

    // Showing it is what is recorded.
    await expect(page.getByTestId("notice-info")).toContainText(
      "We have noted that the current version was shown to you.",
    );
    await expect
      .poll(async () => (await user<Records>("grace", "/records")).events.map((e) => e.type))
      .toContain("notice_shown");
    const { events } = await user<Records>("grace", "/records");
    expect(events.filter((event) => event.type === "accepted")).toEqual([]);
    await shot(page, "user-privacy-notice");

    // The earlier version stays readable.
    const versions = page.getByTestId("versions").getByRole("link");
    await expect(versions).toHaveCount(2);
    await versions.nth(1).click();
    await expect(page.getByText("You are reading an earlier version")).toBeVisible();
    await expect(page.getByRole("article")).not.toContainText("offers from our partners");
    await page.getByRole("link", { name: "Read the current version" }).click();
    await expect(page.getByRole("article")).toContainText("offers from our partners");
  });

  test("terms are accepted actively, with a button", async ({ page }) => {
    await page.goto(await privacyCentreLink("grace", { path: "/documents/terms" }));
    await expect(page.getByRole("heading", { name: "Terms", level: 1 })).toBeVisible();
    const acceptance = page.getByTestId("acceptance");
    await expect(acceptance).toContainText("reading it or doing nothing is not acceptance");
    // Reading alone records no acceptance.
    expect(
      (await user<Records>("grace", "/records")).events.filter((e) => e.type === "accepted"),
    ).toEqual([]);
    await shot(page, "user-terms-acceptance");
    await acceptance.getByRole("button", { name: "Accept this version" }).click();
    await expect(page.getByTestId("accepted")).toContainText("You have accepted this document");
    const accepted = (await user<Records>("grace", "/records")).events.filter(
      (event) => event.type === "accepted",
    );
    expect(accepted.map((event) => event.document)).toEqual(["terms"]);
  });
});
