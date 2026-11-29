import { asHash, toTimestamp, type Webhook } from "@consentedge/schema";
import { expect, test } from "vitest";
import {
  ACCOUNT,
  ACME,
  ALICE,
  APP_BASE,
  BOB,
  generate,
  harness,
  NEWSLETTER,
  ORG_DATA,
  POLICY,
  SUMMARIES,
  type Harness,
} from "./support/fixtures.ts";

async function publishDocument(
  h: Harness,
  document: string,
  revision: number,
  locale = "en",
): Promise<void> {
  const webhook: Webhook = {
    v: 0,
    id: `wh_${document}_${revision}_${locale}`,
    sentAt: toTimestamp(h.clock.now()),
    type: "policy.published",
    policy: POLICY,
    document,
    locale,
    region: "EU",
    revision,
    manifest: h.core.published?.hash ?? POLICY,
    effectiveAt: toTimestamp(h.clock.now() + revision),
    tier: "breaking",
    noticeFrom: toTimestamp(h.clock.now() + revision),
  };
  const request = await h.core.signedRequest("POST", `${APP_BASE}/webhooks`, webhook);
  expect((await h.ce.handler({ basePath: "/consentedge" })(request)).status).toBe(204);
}

test("a new subject is told about optional purposes once; they stay off", async () => {
  const h = await harness();
  await h.ce.sync();
  h.core.reachable = false;

  const prompts = await h.ce.pendingPrompts(ALICE);
  expect(prompts).toEqual([
    {
      kind: "announcement",
      for: ALICE,
      purpose: NEWSLETTER,
      revision: 1,
      section: {
        hash: h.generated.manifest.purposes[0]?.section?.hash,
        path: "sections/newsletter.md",
        // The normalised text compiled into the app, served without core.
        text: "We send you our newsletter.",
      },
    },
    {
      kind: "announcement",
      for: ALICE,
      purpose: SUMMARIES,
      revision: 1,
      section: {
        hash: h.generated.manifest.purposes[1]?.section?.hash,
        path: "sections/summaries.md",
        text: "We summarise your commits with an AI service.",
      },
    },
  ]);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);

  await h.ce.markAnnounced(ALICE, [NEWSLETTER, SUMMARIES, "example/unknown"]);
  expect(await h.ce.pendingPrompts(ALICE)).toEqual([]);
  // Another subject is still told.
  expect(await h.ce.pendingPrompts(BOB)).toHaveLength(2);
});

test("an additive change announces the new optional purpose, which starts off", async () => {
  const built = await generate();
  const before = {
    ...built.manifest,
    purposes: built.manifest.purposes.filter((purpose) => purpose.id !== SUMMARIES),
    stores: built.manifest.stores.filter((store) => store.id !== "d1:summaries"),
    features: [],
  };
  const h = await harness({ publish: false });
  await h.core.publish(before);
  await h.ce.sync();
  await h.ce.markAnnounced(ALICE, [NEWSLETTER]);
  expect(await h.ce.pendingPrompts(ALICE)).toEqual([]);

  // The additive change is published.
  await h.core.publish(built.manifest);
  await h.ce.sync();
  expect(await h.ce.entitled(ALICE, SUMMARIES)).toBe(false);
  expect(await h.ce.pendingPrompts(ALICE)).toMatchObject([
    { kind: "announcement", purpose: SUMMARIES, for: ALICE },
  ]);
});

test("answered purposes are not asked again; withdrawn ones stay quiet", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  await h.ce.grant({ subject: ALICE, purpose: SUMMARIES });
  h.clock.advance(1000);
  await h.ce.withdraw({ subject: ALICE, purpose: SUMMARIES });
  expect(await h.ce.pendingPrompts(ALICE)).toEqual([]);
});

test("a section that is not the compiled-in one comes without text", async () => {
  const h = await harness({ publish: false });
  const built = await generate();
  const other = asHash(`sha256:${"9".repeat(64)}`);
  const newsletter = built.manifest.purposes.find((purpose) => purpose.id === NEWSLETTER);
  if (newsletter?.section) newsletter.section.hash = other;
  await h.core.publish(built.manifest);
  await h.ce.sync();
  const [first] = await h.ce.pendingPrompts(ALICE);
  expect(first).toMatchObject({ purpose: NEWSLETTER });
  expect(first).toHaveProperty("section", { hash: other, path: "sections/newsletter.md" });
});

test("documents needing acceptance are prompted for the responsible party", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.markAnnounced(ALICE, [NEWSLETTER, SUMMARIES]);
  await h.ce.markAnnounced(ACME, [NEWSLETTER, SUMMARIES]);
  // Nothing to accept before core has published the documents.
  expect(await h.ce.pendingPrompts(ALICE, { org: ACME })).toEqual([]);

  await publishDocument(h, "terms", 1);
  await publishDocument(h, "data_use", 1);
  await publishDocument(h, "privacy_notice", 1);
  const account = h.generated.manifest.purposes.find((purpose) => purpose.id === ACCOUNT);

  expect(await h.ce.pendingPrompts(ALICE, { org: ACME })).toEqual([
    {
      kind: "acceptance",
      cause: "first",
      for: ALICE,
      document: "terms",
      revision: 1,
      policy: POLICY,
      purposes: [ACCOUNT],
      sections: [
        {
          hash: account?.section?.hash,
          path: "sections/account.md",
          text: "We keep your account.",
        },
      ],
    },
    // A contract binds the organisation too.
    expect.objectContaining({ kind: "acceptance", for: ACME, document: "terms" }),
    // Confidentiality terms are the organisation's alone.
    {
      kind: "acceptance",
      cause: "first",
      for: ACME,
      document: "data_use",
      revision: 1,
      policy: POLICY,
      purposes: [ORG_DATA],
      sections: [],
    },
    {
      kind: "notice",
      cause: "first",
      for: ALICE,
      document: "privacy_notice",
      policy: POLICY,
      tier: "breaking",
    },
  ]);
  // Without an organisation, only the person's own documents.
  expect((await h.ce.pendingPrompts(ALICE)).map((prompt) => prompt.kind)).toEqual([
    "acceptance",
    "notice",
  ]);

  await h.ce.accept({ subject: ALICE, document: "terms" });
  await h.ce.accept({ subject: ACME, document: "terms", actor: BOB });
  await h.ce.accept({ subject: ACME, document: "data_use", actor: BOB });
  await h.ce.noticeShown({ subject: ALICE, document: "privacy_notice" });
  expect(await h.ce.pendingPrompts(ALICE, { org: ACME })).toEqual([]);

  // A breaking change to the terms raises the document revision: accept again.
  await publishDocument(h, "terms", 2);
  expect(await h.ce.pendingPrompts(ALICE)).toMatchObject([
    { kind: "acceptance", cause: "revised", for: ALICE, document: "terms", revision: 2 },
  ]);
});

test("with several versions of a document the locale and region pick the policy", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.markAnnounced(ALICE, [NEWSLETTER, SUMMARIES]);
  await publishDocument(h, "privacy_notice", 1, "en");
  await publishDocument(h, "privacy_notice", 1, "de");
  // Ambiguous without a locale: the prompt comes without a policy version.
  expect(await h.ce.pendingPrompts(ALICE)).toEqual([
    { kind: "notice", cause: "first", for: ALICE, document: "privacy_notice" },
  ]);
  expect(await h.ce.pendingPrompts(ALICE, { locale: "de", region: "EU" })).toEqual([
    {
      kind: "notice",
      cause: "first",
      for: ALICE,
      document: "privacy_notice",
      policy: POLICY,
      tier: "breaking",
    },
  ]);
  await h.ce.noticeShown({
    subject: ALICE,
    document: "privacy_notice",
    context: { locale: "de", region: "EU" },
  });
  expect(await h.ce.pendingPrompts(ALICE)).toEqual([]);
});
