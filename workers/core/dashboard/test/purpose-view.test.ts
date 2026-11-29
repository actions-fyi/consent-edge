import type { Hash } from "@consentedge/schema";
import { expect, test } from "vitest";
import type { ChoiceView, DocumentInForce } from "../src/user/api.ts";
import {
  acceptanceOwedBy,
  asksForAcceptance,
  groupChoices,
  offersErasure,
  owesNotice,
  policyShown,
  purposeText,
  switchView,
} from "../src/user/purpose-view.ts";

const HASH = `sha256:${"a".repeat(64)}` as Hash;

/** A consent purpose as core reports it; `change` overrides members. */
export function choice(change: Partial<ChoiceView> = {}): ChoiceView {
  return {
    purpose: "shop/newsletter",
    instrument: "consent",
    class: "personal",
    owner: "person",
    optional: true,
    revision: 1,
    enabled: true,
    entitled: false,
    reason: "consent_missing",
    party: "subject",
    document: null,
    grant: null,
    canChange: true,
    refusal: null,
    canObject: false,
    objectionRefusal: "not_objectable",
    data: { "contact.email": ["use", "share"] },
    recipients: ["mailer.example"],
    retention: "P2Y",
    section: { hash: HASH, text: "## Newsletter\n\nOnce a month we write to you." },
    ...change,
  } as ChoiceView;
}

const grant = (state: string) => ({ state, revision: 1, occurredAt: "2026-11-29T12:00:00.000Z" });

test("an undecided, enabled purpose can be switched on", () => {
  expect(switchView(choice())).toEqual({ on: false, usable: true, blocked: null, outdated: false });
});

test("a granted purpose can always be switched off, enabled or not", () => {
  expect(switchView(choice({ grant: grant("granted") }))).toMatchObject({ on: true, usable: true });
  expect(switchView(choice({ grant: grant("granted"), enabled: false }))).toMatchObject({
    on: true,
    usable: true,
    blocked: null,
  });
});

test("a purpose the deployment does not offer cannot be switched on", () => {
  expect(switchView(choice({ enabled: false }))).toEqual({
    on: false,
    usable: false,
    blocked: "purpose_disabled",
    outdated: false,
  });
});

test("an outdated consent does not count and can be given again", () => {
  expect(switchView(choice({ grant: grant("outdated") }))).toEqual({
    on: false,
    usable: true,
    blocked: null,
    outdated: true,
  });
});

test("a session that may not decide sees the state but cannot change it", () => {
  expect(
    switchView(
      choice({ grant: grant("granted"), canChange: false, refusal: "not_the_data_subject" }),
    ),
  ).toEqual({ on: true, usable: false, blocked: "not_the_data_subject", outdated: false });
});

test("the heading is the section's own, or made from the purpose's name", () => {
  expect(purposeText(choice()).title).toBe("Newsletter");
  expect(purposeText(choice()).body).toHaveLength(1);
  expect(purposeText(choice({ section: null, purpose: "shop/product-analytics" }))).toEqual({
    title: "Product analytics",
    body: [],
  });
});

const doc = (document: string, id: string, hashes: string[]): DocumentInForce => ({
  id,
  document,
  locale: "en",
  region: "EU",
  revision: 1,
  tier: "additive",
  effectiveAt: "2026-11-29T12:00:00.000Z",
  publishedAt: "2026-11-29T12:00:00.000Z",
  acceptance: "none",
  acceptedRevision: null,
  organisation: null,
  sections: hashes.map((hash) => ({ hash: hash as Hash, text: "" })),
});

test("the version shown with a decision is the one that contains the purpose's text", () => {
  const documents = [doc("terms", "v-terms", [HASH]), doc("privacy_notice", "v-notice", [HASH])];
  expect(policyShown(choice(), documents)).toBe("v-notice");
  expect(policyShown(choice(), [documents[0] as DocumentInForce])).toBe("v-terms");
  expect(policyShown(choice(), [doc("privacy_notice", "v", ["sha256:other"])])).toBeUndefined();
  expect(policyShown(choice({ section: null }), documents)).toBeUndefined();
});

test("purposes are grouped into those decided here and the others", () => {
  const groups = groupChoices([
    choice(),
    choice({ purpose: "shop/account", instrument: "contract" }),
  ]);
  expect(groups.consent.map((entry) => entry.purpose)).toEqual(["shop/newsletter"]);
  expect(groups.other.map((entry) => entry.purpose)).toEqual(["shop/account"]);
});

test("the privacy notice is never a document to accept", () => {
  const prompts = [
    { kind: "acceptance", document: "privacy_notice" },
    { kind: "acceptance", document: "terms" },
    { kind: "notice", document: "data_use" },
  ];
  expect(asksForAcceptance("privacy_notice", prompts)).toBe(false);
  expect(asksForAcceptance("terms", prompts)).toBe(true);
  expect(asksForAcceptance("data_use", prompts)).toBe(false);
  expect(owesNotice("data_use", prompts)).toBe(true);
  expect(owesNotice("terms", prompts)).toBe(false);
});

test("who has yet to accept a document follows from the purposes that wait for it", () => {
  const terms = { document: "terms", reason: "terms_not_accepted" } as const;
  const agreement = { document: "processing_agreement", reason: "organisation_not_accepted" };
  expect(acceptanceOwedBy("terms", [choice({ ...terms, party: "subject" })])).toEqual({
    subject: true,
    organisation: false,
  });
  // The organisation is named first; the person's own turn comes after it.
  expect(acceptanceOwedBy("terms", [choice({ ...terms, party: "organisation" })])).toEqual({
    subject: false,
    organisation: true,
  });
  expect(
    acceptanceOwedBy("processing_agreement", [
      choice({ ...agreement, party: "organisation" } as Partial<ChoiceView>),
      choice({ ...terms, party: "subject" }),
    ]),
  ).toEqual({ subject: false, organisation: true });
  // A purpose that is entitled, or waits for something else, owes nothing.
  expect(
    acceptanceOwedBy("terms", [
      choice({ document: "terms", reason: "ok", party: null }),
      choice({ document: "terms", reason: "purpose_disabled", party: null }),
    ]),
  ).toEqual({ subject: false, organisation: false });
});

test("erasing one purpose's data is offered for optional purposes only", () => {
  expect(offersErasure(choice())).toBe(true);
  expect(offersErasure(choice({ optional: false }))).toBe(false);
});
