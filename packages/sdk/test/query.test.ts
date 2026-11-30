import { expect, test } from "vitest";
import {
  ConfigurationError,
  consentTo,
  consentToFeature,
  userConsentTo,
  userConsentToFeature,
} from "../src/index.ts";
import { sync } from "../src/sync.ts";
import { org, person, world } from "./support/harness.ts";

test("the consent state of a declaration and of a feature for the party of the request", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    async () => ({
      newsletter: await consentTo("newsletter"),
      account: await consentTo("account"),
      digest: await consentToFeature("digest"),
      insights: await consentToFeature("insights"),
    }),
  );
  expect(value.newsletter).toEqual({ declaration: "newsletter", entitled: true, reason: "ok" });
  expect(value.account.entitled).toBe(true);
  expect(value.digest).toEqual({
    feature: "digest",
    entitled: true,
    declarations: [{ declaration: "newsletter", entitled: true, reason: "ok" }],
  });
  // A feature needs every one of its declarations.
  expect(value.insights.entitled).toBe(false);
  // Offered on the consent page and not allowed: declined.
  expect(value.insights.declarations.map((answer) => answer.reason)).toEqual([
    "ok",
    "consent_declined",
  ]);
  await expect(
    w.call({}, () => consentToFeature("no-such-feature" as "digest")),
  ).rejects.toBeInstanceOf(ConfigurationError);
});

test("the consent state for an opaque user ID comes from the app's own records", async () => {
  const w = await world();
  const [yes, no] = [w.user(), w.user()];
  await w.core.consent(person(yes), ["newsletter", "performance-tracking"], { region: "DE" });
  await sync(w.inst);
  w.core.reachable = false;
  // Asked in a request of somebody else, or of nobody: no request of that user is needed.
  const { value } = await w.call({}, async () => ({
    yes: await userConsentTo(yes, "newsletter"),
    no: await userConsentTo(no, "newsletter"),
    feature: await userConsentToFeature(yes, "insights"),
    other: await userConsentToFeature(no, "insights"),
  }));
  expect(value.yes).toEqual({ declaration: "newsletter", entitled: true, reason: "ok" });
  expect(value.no).toEqual({
    declaration: "newsletter",
    entitled: false,
    reason: "consent_missing",
  });
  expect(value.feature.entitled).toBe(true);
  expect(value.other.entitled).toBe(false);
  await expect(
    w.call({}, () => userConsentTo("a@example.test", "newsletter")),
  ).rejects.toBeInstanceOf(ConfigurationError);
});

test("the place of a query is the one given, else the one of the latest consent, else unknown", async () => {
  const w = await world();
  const [german, brazilian, unknown] = [w.user(), w.user(), w.user()];
  await w.core.consent(person(german), ["performance-tracking"], { region: "DE" });
  await w.core.consent(person(brazilian), ["performance-tracking"], { region: "BR" });
  await w.core.consent(person(unknown), ["performance-tracking"]);
  await sync(w.inst);
  const reason = async (user: string, region?: string): Promise<string> =>
    (
      await w.background(() =>
        userConsentTo(region === undefined ? user : { user, region }, "performance-tracking"),
      )
    ).reason;
  expect(await reason(german)).toBe("ok");
  expect(await reason(brazilian)).toBe("not_in_jurisdiction");
  // An unknown place gets the strictest rule and counts as the European Union.
  expect(await reason(unknown)).toBe("ok");
  expect(await reason(german, "US-NY")).toBe("not_in_jurisdiction");
  expect(await reason(brazilian, "US-CA")).toBe("ok");
});

test("a member is checked against the organisation, and has no consent of their own", async () => {
  const memberships: Record<string, string> = {};
  const w = await world({ organisationOf: (user) => memberships[user] ?? null });
  const [member, representative, outsider] = [w.user(), w.user(), w.user()];
  const acme = `acme${w.user()}`;
  memberships[member] = acme;
  memberships[representative] = acme;
  // The representative consented for the organisation.
  await w.core.consent(org(acme), ["team-directory"], { actor: person(representative) });
  // The member's own "consent" to an organisation's declaration would be worth nothing; a
  // person's consent to a person's declaration is theirs alone.
  await w.core.consent(person(member), ["newsletter"]);
  await sync(w.inst);

  const answers = await w.background(async () => ({
    member: await userConsentTo(member, "team-directory"),
    representative: await userConsentTo(representative, "team-directory"),
    outsider: await userConsentTo(outsider, "team-directory"),
    explicit: await userConsentTo({ user: outsider, organisation: acme }, "team-directory"),
    none: await userConsentTo({ user: member, organisation: null }, "team-directory"),
    feature: await userConsentToFeature(member, "directory"),
    own: await userConsentTo(member, "newsletter"),
    others: await userConsentTo(representative, "newsletter"),
  }));
  expect(answers.member.entitled).toBe(true);
  expect(answers.representative.entitled).toBe(true);
  expect(answers.outsider).toMatchObject({ entitled: false, reason: "wrong_party_kind" });
  expect(answers.explicit.entitled).toBe(true);
  expect(answers.none.reason).toBe("wrong_party_kind");
  expect(answers.feature.entitled).toBe(true);
  expect(answers.own.entitled).toBe(true);
  expect(answers.others.reason).toBe("consent_missing");

  // In a request the party is the organisation: its consent counts, a person's does not apply.
  const request = await w.call(
    {
      session: { user: member, organisation: acme },
      consent: await w.gate.header(w.core, org(acme)),
    },
    async () => ({
      directory: await consentTo("team-directory"),
      newsletter: await consentTo("newsletter"),
    }),
  );
  expect(request.value.directory.entitled).toBe(true);
  expect(request.value.newsletter.reason).toBe("wrong_party_kind");
});
