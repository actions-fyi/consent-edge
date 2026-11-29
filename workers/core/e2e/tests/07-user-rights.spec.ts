import { hashSection, PROTOCOL_HEADER } from "@consentedge/schema";
import type { ManifestCurrentResponse } from "@consentedge/schema";
import {
  APP,
  approveAndPublish,
  baseline,
  enablePurpose,
  mint,
  privacyCentreLink,
  REF,
  REPOSITORY,
  user,
} from "../support/api.ts";
import { expect, shot, test } from "../support/fixtures.ts";
import { CORE_ORIGIN } from "../support/ports.ts";

interface Choices {
  purposes: { purpose: string; grant: { state: string } | null; entitled: boolean }[];
}
interface Requests {
  requests: { kind: string; purpose: string | null; deadline: string }[];
}

const ALL = ["consent.manage", "terms.accept", "data.request", "privacy.manage"];
const ORG = `org:${APP}/acme`;
const fraud = `${APP}/fraud-prevention`;
const hosting = `${APP}/team-hosting`;
const HOSTING_TEXT =
  "## Processing for your organisation\n\nWe keep your team's orders on your organisation's behalf.";

async function ci<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${CORE_ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${await mint("ci", { repository: REPOSITORY, ref: REF })}`,
      "content-type": "application/json",
      [PROTOCOL_HEADER]: "0",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

/** Adds a purpose that rests on a processing agreement with the organisation, and publishes. */
async function publishOrganisationPurpose(): Promise<void> {
  const { manifest } = await ci<ManifestCurrentResponse>(`/v1/apps/${APP}/manifests/current`);
  if (manifest.purposes.some((purpose) => purpose.id === hosting)) return;
  const hash = await hashSection(HOSTING_TEXT);
  const submitted = await ci<{ policyVersions: { id: string }[] }>(`/v1/apps/${APP}/manifests`, {
    manifest: {
      ...manifest,
      commit: "7a11c0de",
      purposes: [
        ...manifest.purposes,
        {
          id: hosting,
          class: "confidential",
          owner: "organisation",
          instrument: "processor_agreement",
          optional: true,
          revision: 1,
          data: { "team.orders": ["store"] },
          recipients: [],
          section: { path: "sections/team-hosting.md", hash },
        },
      ],
    },
    sections: [{ hash, text: HOSTING_TEXT }],
    tier: "additive",
  });
  await approveAndPublish(submitted.policyVersions.map((version) => version.id));
  await enablePurpose(hosting);
}

test.describe("user dashboard: objection, erasure of one purpose, acceptance for an organisation", () => {
  test.beforeAll(async () => {
    await baseline();
    await enablePurpose(fraud);
  });

  test("a user objects to a purpose that runs on a legitimate interest", async ({ page }) => {
    await page.goto(await privacyCentreLink("rita", { authority: ALL }));
    const card = page.locator(`[data-purpose="${fraud}"]`);
    await expect(card).toContainText("Always active");
    await expect(card.getByTestId("choice-state")).toContainText("with the button below");

    // Asked first; cancelling records nothing.
    await card.getByTestId("object").click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("stops using your data for this purpose");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(
      (await user<Choices>("rita", "/choices")).purposes.find((p) => p.purpose === fraud)?.grant,
    ).toBeNull();

    await card.getByTestId("object").click();
    await dialog.getByRole("button", { name: "Object to this" }).click();
    await expect(card.getByTestId("objected")).toContainText("Stopped: you objected");
    await expect(card.getByTestId("choice-state")).toContainText("You objected on");
    await expect(card.getByTestId("object")).toHaveCount(0);
    await shot(page, "user-objection");
    const after = (await user<Choices>("rita", "/choices")).purposes.find(
      (purpose) => purpose.purpose === fraud,
    );
    expect(after).toMatchObject({ entitled: false, grant: { state: "objected" } });
  });

  test("without the authority the objection is not offered", async ({ page }) => {
    await page.goto(await privacyCentreLink("sam"));
    const card = page.locator(`[data-purpose="${fraud}"]`);
    await expect(card.getByTestId("choice-state")).toContainText("contact the service");
    await expect(card.getByTestId("object")).toHaveCount(0);
  });

  test("a user asks for the erasure of one purpose's data", async ({ page }) => {
    await page.goto(await privacyCentreLink("rita", { authority: ALL }));
    const card = page.locator(`[data-purpose="${APP}/newsletter"]`);
    // Offered for optional purposes, not for what the contract needs.
    await expect(
      page.locator(`[data-purpose="${APP}/account"]`).getByTestId("erase-purpose"),
    ).toHaveCount(0);
    await card.getByTestId("erase-purpose").click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("for this purpose alone");
    await dialog.getByRole("button", { name: "Erase the data of this purpose" }).click();
    await expect(card.getByTestId("choice-note")).toContainText("Your request is filed.");

    const { requests } = await user<Requests>("rita", "/requests");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ kind: "erasure", purpose: `${APP}/newsletter` });
    const days = (Date.parse(requests[0]?.deadline ?? "") - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(27);
    expect(days).toBeLessThan(32);

    await page.getByRole("link", { name: "Your data" }).click();
    const item = page.getByTestId("requests").getByRole("listitem");
    await expect(item).toHaveCount(1);
    await expect(item).toContainText("Only the data of");
    await expect(item).toContainText(`${APP}/newsletter`);
  });

  test("a person with the authority accepts the processing agreement for the organisation", async ({
    page,
  }) => {
    await publishOrganisationPurpose();
    await page.goto(
      await privacyCentreLink("olga", { org: ORG, authority: ALL, path: "/documents" }),
    );
    // The terms wait for the organisation too: a contract binds it and each of its members.
    await expect(page.getByRole("article", { name: "Processing agreement" })).toContainText(
      "Waiting for your organisation's acceptance",
    );
    await page.getByRole("link", { name: "Processing agreement" }).click();
    const acceptance = page.getByTestId("org-acceptance");
    await expect(acceptance).toContainText("The organisation acme has not accepted this version");
    // The person is not asked to accept it for themselves.
    await expect(page.getByTestId("acceptance")).toHaveCount(0);
    await acceptance.getByRole("button", { name: "Accept for the organisation" }).click();
    await expect(page.getByTestId("org-accepted")).toContainText(
      "The organisation acme has accepted this document",
    );
    await shot(page, "user-organisation-acceptance");

    // Recorded for the organisation, with the person as the actor; nothing for the person.
    const own = await user<{ events: { type: string }[] }>("olga", "/records");
    expect(own.events.filter((event) => event.type === "accepted")).toEqual([]);
    const identity = await mint("identity", { app: APP, user: "olga", subject: ORG, org: ORG });
    const session = (await (
      await fetch(`${CORE_ORIGIN}/user/api/session`, {
        method: "POST",
        headers: { authorization: `Bearer ${identity}` },
      })
    ).json()) as { token: string };
    const records = (await (
      await fetch(`${CORE_ORIGIN}/user/api/records`, {
        headers: { authorization: `Bearer ${session.token}` },
      })
    ).json()) as { events: { type: string; subject: string; actor: string; document: string }[] };
    expect(records.events).toEqual([
      expect.objectContaining({
        type: "accepted",
        subject: ORG,
        actor: `person:${APP}/olga`,
        document: "processing_agreement",
      }),
    ]);
  });

  test("a member without the authority sees why they cannot accept", async ({ page }) => {
    await enablePurpose(hosting);
    await page.goto(
      await privacyCentreLink("pia", {
        org: `org:${APP}/other-team`,
        authority: ["consent.manage"],
        path: "/documents/processing_agreement",
      }),
    );
    const acceptance = page.getByTestId("org-acceptance");
    await expect(
      acceptance.getByRole("button", { name: "Accept for the organisation" }),
    ).toBeDisabled();
    await expect(page.getByText("may not accept documents for the organisation")).toBeVisible();
  });
});
