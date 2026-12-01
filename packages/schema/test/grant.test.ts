import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  canConsent,
  computeConsentState,
  computeGrant,
  consentExpired,
  ConsentStateSchema,
  consentValidityMs,
  consentVersion,
  decideAll,
  DEFAULT_CONSENT_VALIDITY,
  DEFAULT_SKEW_WINDOW_MS,
  entitled,
  entitledDeclarations,
  GRANT_STATES,
  promptDecision,
  refreshConsentState,
  subjectDigest,
  type EntitlementContext,
  type GrantState,
  type OfferedDeclaration,
  type StoredEvent,
  erasurePosition,
} from "../src/index.ts";
import {
  at,
  consented,
  DE,
  h,
  JP,
  prng,
  shuffle,
  snapshots,
  policyOf,
  UNKNOWN,
  US_CA,
  withdrew,
} from "./fixtures.ts";

const YEAR = consentValidityMs();

function grant(events: StoredEvent[], revision = 1, declaration = "newsletter") {
  return computeGrant(events, { declaration, currentRevision: revision });
}

describe("computeGrant (§7, State)", () => {
  test("the states", () => {
    expect(GRANT_STATES).toEqual([
      "granted",
      "outdated",
      "expired",
      "declined",
      "withdrawn",
      "none",
    ]);
    expect(DEFAULT_SKEW_WINDOW_MS).toBe(0);
  });

  test("no record: none, which is not a refusal", () => {
    expect(grant([])).toEqual({ state: "none" });
    expect(grant([consented(["other"], 0), withdrew(["other"], 1)])).toEqual({ state: "none" });
  });

  test("a consent grants what it lists and declines what it only offered", () => {
    const record = consented(["newsletter"], 0, { declined: ["ads"] });
    expect(grant([record])).toEqual({
      state: "granted",
      revision: 1,
      event: record.id,
      occurredAt: at(0),
      since: at(0),
    });
    expect(grant([record], 1, "ads")).toEqual({
      state: "declined",
      event: record.id,
      occurredAt: at(0),
    });
  });

  test("a withdrawal is its own record, and the latest record decides", () => {
    const given = consented(["newsletter"], 0);
    const taken = withdrew(["newsletter"], 10);
    const again = consented(["newsletter"], 20);
    expect(grant([given, taken]).state).toBe("withdrawn");
    expect(grant([given, taken]).event).toBe(taken.id);
    expect(grant([given, taken, again]).state).toBe("granted");
    expect(
      grant([given, taken, again, consented([], 30, { declined: ["newsletter"] })]).state,
    ).toBe("declined");
  });

  test("order is by occurredAt, then by id, not by arrival", () => {
    const records = [
      consented(["newsletter"], 0),
      withdrew(["newsletter"], 10),
      consented(["newsletter"], 20),
    ];
    const random = prng(3);
    for (let round = 0; round < 20; round++) {
      expect(grant(shuffle(records, random)).state).toBe("granted");
    }
    const low = consented(["newsletter"], 5, { id: h("1") });
    const high = withdrew(["newsletter"], 5, { id: h("2") });
    expect(grant([high, low]).state).toBe("withdrawn");
  });

  test("at the same instant the withdrawal wins, whatever the ids", () => {
    const granted = consented(["newsletter"], 5, { id: h("2") });
    const withdrawn = withdrew(["newsletter"], 5, { id: h("1") });
    expect(grant([granted, withdrawn]).state).toBe("withdrawn");
  });

  test("a skew window lets a withdrawal win over a grant shortly after it", () => {
    const records = [withdrew(["newsletter"], 0), consented(["newsletter"], 60)];
    const options = { declaration: "newsletter", currentRevision: 1 };
    expect(computeGrant(records, options).state).toBe("granted");
    expect(computeGrant(records, { ...options, skewWindowMs: 60_000 }).state).toBe("withdrawn");
    expect(computeGrant(records, { ...options, skewWindowMs: 59_999 }).state).toBe("granted");
  });

  test("a grant for another revision is outdated and does not count", () => {
    const record = consented(["newsletter"], 0, { revision: 1 });
    expect(grant([record], 2)).toMatchObject({ state: "outdated", revision: 1 });
    expect(grant([record, consented(["newsletter"], 5, { revision: 2 })], 2).state).toBe("granted");
  });

  test("a consent expires after the validity", () => {
    const record = consented(["newsletter"], 0);
    const options = { declaration: "newsletter", currentRevision: 1 };
    const start = Date.parse(at(0));
    const state = (now: number): GrantState =>
      computeGrant([record], { ...options, expiry: { now, validityMs: YEAR } }).state;
    expect(state(start + YEAR - 1)).toBe("granted");
    expect(state(start + YEAR)).toBe("expired");
    expect(computeGrant([record], options).state).toBe("granted");
    expect(
      computeGrant([record, withdrew(["newsletter"], 5)], {
        ...options,
        expiry: { now: start + 2 * YEAR, validityMs: YEAR },
      }).state,
    ).toBe("withdrawn");
  });

  test("a merge record grants what it carries, counted from the visitor's consent", () => {
    const merged: StoredEvent = {
      id: h("9"),
      v: 0,
      type: "merged",
      app: "example",
      subject: "person:example/8841",
      actor: "person:example/8841",
      authority: ["consent.manage"],
      occurredAt: at(100),
      origin: "gate",
      from: "device:x",
      carried: {
        newsletter: {
          revision: 1,
          version: 1,
          policy: h("e"),
          block: h("b"),
          consent: h("c"),
          givenAt: at(-500),
        },
      },
    };
    expect(grant([merged])).toEqual({
      state: "granted",
      revision: 1,
      event: merged.id,
      occurredAt: at(100),
      since: at(-500),
    });
    expect(grant([merged], 1, "ads")).toEqual({ state: "none" });
    expect(
      computeGrant([merged], {
        declaration: "newsletter",
        currentRevision: 1,
        expiry: { now: Date.parse(at(-500)) + YEAR, validityMs: YEAR },
      }).state,
    ).toBe("expired");
  });

  test("a consent given under the GPC signal is marked", () => {
    expect(grant([consented(["newsletter"], 0, { gpc: true })]).gpc).toBe(true);
    expect(grant([consented(["newsletter"], 0, { gpc: false })]).gpc).toBeUndefined();
  });

  test("an event that arrives twice counts once, and other subjects can be filtered", () => {
    const record = consented(["newsletter"], 0);
    const other = withdrew(["newsletter"], 5, { subject: "person:example/1" });
    expect(grant([record, record]).state).toBe("granted");
    expect(grant([record, other]).state).toBe("withdrawn");
    expect(
      computeGrant([record, other], {
        declaration: "newsletter",
        currentRevision: 1,
        subject: "person:example/8841",
      }).state,
    ).toBe("granted");
  });
});

describe("erasure (§7)", () => {
  const SUBJECT = "person:example/8841";
  const request = (
    type: "request_erasure" | "request_completed",
    id: string,
    seconds: number,
    more: Record<string, unknown> = {},
  ): StoredEvent =>
    ({
      id: h(id),
      v: 0,
      type,
      app: "example",
      subject: SUBJECT,
      occurredAt: at(seconds),
      origin: "app",
      request: "r1",
      ...(type === "request_erasure" ? { deadline: at(seconds + 1000) } : {}),
      ...more,
    }) as StoredEvent;

  test("a completed erasure of everything ends every grant: the party never answered", async () => {
    const before = [consented(["newsletter"], 0, { declined: ["ads"] }), withdrew(["perf"], 1)];
    const erased = [
      ...before,
      request("request_erasure", "1", 5),
      request("request_completed", "2", 9),
    ];
    expect(grant(before).state).toBe("granted");
    expect(grant(erased)).toEqual({ state: "none" });
    expect(grant(erased, 1, "ads")).toEqual({ state: "none" });
    expect(grant(erased, 1, "perf")).toEqual({ state: "none" });
    expect(erasurePosition(erased)).toEqual({ ms: Date.parse(at(9)), id: h("2") });
    // The order of the input does not matter.
    expect(grant(erased.toReversed())).toEqual({ state: "none" });

    const declarations = await snapshots(
      policyOf(["id: newsletter\noptional: true\nowner: person\ncategory: marketing"]),
    );
    const state = await computeConsentState({
      subject: SUBJECT,
      events: erased,
      version: { number: 1, declarations },
    });
    expect(state.grants).toEqual({ newsletter: { state: "none" } });
    expect(state.answered).toBeNull();
    // The records are still counted: the consent version never goes back.
    expect(state.consentVersion).toBe(2);
  });

  test("what the party chooses after the erasure counts again", () => {
    const again = consented(["newsletter"], 20);
    const events = [
      consented(["newsletter"], 0),
      request("request_erasure", "1", 5),
      request("request_completed", "2", 9),
      again,
    ];
    expect(grant(events)).toMatchObject({ state: "granted", event: again.id });
  });

  test("only a completed erasure of everything, of this party, does that", () => {
    const record = consented(["newsletter"], 0);
    // Requested, not completed.
    expect(grant([record, request("request_erasure", "1", 5)]).state).toBe("granted");
    // The erasure of one declaration's data is not a withdrawal.
    expect(
      grant([
        record,
        request("request_erasure", "1", 5, { declaration: "newsletter" }),
        request("request_completed", "2", 9),
      ]).state,
    ).toBe("granted");
    // A completion that names another request, or an export.
    expect(
      grant([
        record,
        request("request_erasure", "1", 5),
        request("request_completed", "2", 9, { request: "other" }),
      ]).state,
    ).toBe("granted");
    // Another party's erasure.
    const other = { subject: "person:example/1" };
    expect(
      computeGrant(
        [
          record,
          request("request_erasure", "1", 5, other),
          request("request_completed", "2", 9, other),
        ],
        { declaration: "newsletter", currentRevision: 1, subject: SUBJECT },
      ).state,
    ).toBe("granted");
    expect(erasurePosition([record])).toBeUndefined();
  });
});

describe("consent version and state (§7)", () => {
  test("the consent version counts consents, withdrawals and merges of the party", () => {
    const records = [
      consented(["newsletter"], 0),
      withdrew(["newsletter"], 5),
      consented([], 9, { declined: ["newsletter"] }),
    ];
    expect(consentVersion([])).toBe(0);
    expect(consentVersion(records)).toBe(3);
    expect(consentVersion([...records, ...records])).toBe(3);
    expect(
      consentVersion(
        [...records, consented(["x"], 1, { subject: "device:y" })],
        "person:example/8841",
      ),
    ).toBe(3);
    const request: StoredEvent = {
      id: h("7"),
      v: 0,
      type: "request_export",
      app: "example",
      subject: "person:example/8841",
      occurredAt: at(0),
      origin: "core",
      request: "r1",
      deadline: at(1000),
    };
    expect(consentVersion([...records, request])).toBe(3);
  });

  test("validity: one per site, twelve months by default", () => {
    expect(DEFAULT_CONSENT_VALIDITY).toBe("P1Y");
    expect(YEAR).toBe(365 * 86_400_000);
    expect(consentValidityMs("P6M")).toBe(180 * 86_400_000);
    const given = at(0);
    expect(consentExpired(given, Date.parse(given) + YEAR - 1)).toBe(false);
    expect(consentExpired(given, Date.parse(given) + YEAR)).toBe(true);
    expect(consentExpired(given, Date.parse(given) + 86_400_000, "P1D")).toBe(true);
    expect(() => consentValidityMs("a year")).toThrow(TypeError);
  });

  test("the state of a party against the version in force", async () => {
    const declarations = await snapshots(
      policyOf([
        "id: account\noptional: false\nowner: person",
        "id: ads\noptional: true\nowner: person\ncategory: marketing",
        "id: newsletter\noptional: true\nowner: person\ncategory: marketing\nrevision: 2",
        "id: perf\noptional: true\nowner: person\ncategory: measurement",
      ]),
    );
    const first = consented(["newsletter"], 0, { declined: ["ads"], revision: 2, version: 4 });
    const second = withdrew(["newsletter"], 50);
    const other = consented(["perf"], 60, { subject: "device:other" });
    const state = await computeConsentState({
      subject: "person:example/8841",
      events: [first, second, other],
      version: { number: 5, declarations },
    });
    expect(state).toEqual({
      subject: "person:example/8841",
      policyVersion: 5,
      consentVersion: 2,
      digest: await subjectDigest([first.id, second.id]),
      answered: { version: 4, at: at(0) },
      // Nothing was presented for version 5, the one in force.
      presented: [],
      grants: {
        ads: { state: "declined" },
        newsletter: { state: "withdrawn" },
        perf: { state: "none" },
      },
    });
    expect(v.is(ConsentStateSchema, state)).toBe(true);
    const nobody = await computeConsentState({ subject: "device:new", events: [], version: null });
    expect(nobody).toMatchObject({
      policyVersion: null,
      consentVersion: 0,
      answered: null,
      grants: {},
    });
    await expect(
      computeConsentState({ subject: "nobody", events: [], version: null }),
    ).rejects.toThrow(TypeError);
  });

  test("a state from a cookie is refreshed for expiry", async () => {
    const declarations = await snapshots(
      policyOf(["id: ads\noptional: true\nowner: person\ncategory: marketing"]),
    );
    const state = await computeConsentState({
      subject: "device:x",
      events: [consented(["ads"], 0, { subject: "device:x" })],
      version: { number: 1, declarations },
    });
    expect(state.grants["ads"]).toEqual({ state: "granted", revision: 1, since: at(0) });
    const start = Date.parse(at(0));
    expect(refreshConsentState(state, { now: start + YEAR - 1, validityMs: YEAR })).toEqual(state);
    expect(
      refreshConsentState(state, { now: start + YEAR, validityMs: YEAR }).grants["ads"],
    ).toMatchObject({
      state: "expired",
    });
  });
});

const DECLARATIONS: OfferedDeclaration[] = [
  { id: "account", revision: 1, optional: false, owner: "person", dependsOn: [], jurisdiction: [] },
  {
    id: "ads",
    revision: 2,
    optional: true,
    owner: "person",
    dependsOn: ["perf"],
    jurisdiction: [],
  },
  {
    id: "eu-only",
    revision: 1,
    optional: false,
    owner: "person",
    dependsOn: [],
    jurisdiction: ["EU"],
  },
  {
    id: "open-data",
    revision: 1,
    optional: false,
    owner: "public",
    dependsOn: [],
    jurisdiction: [],
  },
  {
    id: "perf",
    revision: 1,
    optional: true,
    owner: "person",
    dependsOn: ["account"],
    jurisdiction: ["EU", "US-CA"],
  },
  {
    id: "team",
    revision: 1,
    optional: true,
    owner: "organisation",
    dependsOn: [],
    jurisdiction: [],
  },
];

function context(overrides: Partial<EntitlementContext> = {}): EntitlementContext {
  return {
    declarations: DECLARATIONS,
    jurisdiction: DE,
    party: {
      kind: "person",
      grants: { ads: { state: "granted", revision: 2 }, perf: { state: "granted", revision: 1 } },
    },
    ...overrides,
  };
}

function reason(declaration: string, overrides: Partial<EntitlementContext> = {}): string {
  const decision = entitled({ ...context(overrides), declaration });
  expect(decision.entitled).toBe(decision.reason === "ok");
  return decision.reason;
}

describe("entitled (§8)", () => {
  test("takes one party: the owner decides who can consent", () => {
    expect(canConsent("person", "person")).toBe(true);
    expect(canConsent("person", "device")).toBe(true);
    expect(canConsent("person", "organisation")).toBe(false);
    expect(canConsent("organisation", "organisation")).toBe(true);
    expect(canConsent("organisation", "person")).toBe(false);
    expect(canConsent("organisation", "device")).toBe(false);
    for (const kind of ["person", "device", "organisation"] as const) {
      expect(canConsent("public", kind)).toBe(false);
    }
  });

  test("a required declaration needs no consent, and no party", () => {
    expect(reason("account")).toBe("ok");
    expect(reason("account", { party: null })).toBe("ok");
    expect(reason("open-data", { party: null })).toBe("ok");
  });

  test("opt-in everywhere: an optional declaration needs the party's grant", () => {
    expect(reason("perf")).toBe("ok");
    expect(reason("perf", { party: null })).toBe("consent_missing");
    expect(reason("perf", { party: { kind: "person", grants: {} } })).toBe("consent_missing");
    for (const jurisdiction of [DE, US_CA, UNKNOWN]) {
      expect(reason("perf", { jurisdiction, party: { kind: "device", grants: {} } })).toBe(
        "consent_missing",
      );
    }
  });

  test.each<[GrantState, number | undefined, string]>([
    ["granted", 1, "ok"],
    ["granted", 2, "consent_outdated"],
    ["granted", undefined, "consent_outdated"],
    ["outdated", 1, "consent_outdated"],
    ["expired", 1, "consent_expired"],
    ["declined", undefined, "consent_declined"],
    ["withdrawn", undefined, "consent_withdrawn"],
    ["none", undefined, "consent_missing"],
  ])("a grant that reads %s at revision %s: %s", (state, revision, expected) => {
    expect(
      reason("perf", { party: { kind: "person", grants: { perf: { state, revision } } } }),
    ).toBe(expected);
  });

  test("the declaration must be offered by the version in force", () => {
    expect(reason("newsletter")).toBe("declaration_not_offered");
    expect(reason("account", { declarations: [] })).toBe("declaration_not_offered");
  });

  test("where no jurisdiction matches, the feature is not available", () => {
    expect(reason("perf", { jurisdiction: JP })).toBe("not_in_jurisdiction");
    expect(reason("perf", { jurisdiction: US_CA })).toBe("ok");
    expect(reason("perf", { jurisdiction: UNKNOWN })).toBe("ok");
    expect(reason("eu-only", { jurisdiction: JP, party: null })).toBe("not_in_jurisdiction");
    expect(reason("eu-only", { jurisdiction: UNKNOWN, party: null })).toBe("ok");
  });

  test("a declaration is entitled only if those it depends on are", () => {
    expect(reason("ads")).toBe("ok");
    const withoutPerf = {
      party: {
        kind: "person" as const,
        grants: { ads: { state: "granted" as const, revision: 2 } },
      },
    };
    expect(entitled({ ...context(withoutPerf), declaration: "ads" })).toEqual({
      declaration: "ads",
      entitled: false,
      reason: "dependency_not_entitled",
      dependency: "perf",
    });
    expect(reason("ads", { jurisdiction: JP })).toBe("dependency_not_entitled");
    const cyclic: OfferedDeclaration[] = [
      { ...(DECLARATIONS[0] as OfferedDeclaration), id: "a", dependsOn: ["b"] },
      { ...(DECLARATIONS[0] as OfferedDeclaration), id: "b", dependsOn: ["a"] },
    ];
    expect(reason("a", { declarations: cyclic })).toBe("dependency_not_entitled");
  });

  test("an organisation's data needs the organisation; members are checked against it", () => {
    expect(reason("team")).toBe("wrong_party_kind");
    expect(
      reason("team", {
        party: { kind: "device", grants: { team: { state: "granted", revision: 1 } } },
      }),
    ).toBe("wrong_party_kind");
    const organisation = {
      kind: "organisation" as const,
      grants: { team: { state: "granted" as const, revision: 1 } },
    };
    expect(reason("team", { party: organisation })).toBe("ok");
    expect(reason("perf", { party: organisation })).toBe("wrong_party_kind");
    expect(reason("account", { party: organisation })).toBe("ok");
  });

  test("a declaration the GPC signal refuses is not entitled", () => {
    expect(reason("perf", { refused: ["perf"] })).toBe("gpc_refused");
    expect(reason("ads", { refused: ["perf"] })).toBe("dependency_not_entitled");
    expect(reason("account", { refused: ["account"] })).toBe("ok");
  });

  test("all decisions, and the entitled declarations, sorted", () => {
    expect(
      decideAll(context()).map((decision) => `${decision.declaration}:${decision.reason}`),
    ).toEqual([
      "account:ok",
      "ads:ok",
      "eu-only:ok",
      "open-data:ok",
      "perf:ok",
      "team:wrong_party_kind",
    ]);
    expect(entitledDeclarations(context({ party: null, jurisdiction: JP }))).toEqual([
      "account",
      "open-data",
    ]);
  });
});

describe("promptDecision (§8)", () => {
  const input = {
    declarations: DECLARATIONS,
    policyVersion: 3,
    kind: "person" as const,
    jurisdiction: DE,
    state: null,
  };
  const answered = (version: number, grants: Record<string, GrantState>) => ({
    answered: { version, at: at(0) },
    // The state is computed against version 3, the one in force.
    policyVersion: 3,
    presented: version === 3 ? Object.keys(grants).toSorted() : [],
    grants: Object.fromEntries(Object.entries(grants).map(([id, state]) => [id, { state }])),
  });

  test("a party that never answered is asked for what applies to it", () => {
    expect(promptDecision(input)).toEqual({
      needed: true,
      reason: "never_asked",
      offer: ["ads", "perf"],
      required: [],
      present: ["ads", "perf"],
      entry: [],
    });
    expect(promptDecision({ ...input, kind: "organisation" }).offer).toEqual(["team"]);
    expect(promptDecision({ ...input, jurisdiction: JP }).offer).toEqual(["ads"]);
  });

  test("nothing optional applies: nothing is asked", () => {
    expect(
      promptDecision({ ...input, declarations: DECLARATIONS.filter((entry) => !entry.optional) }),
    ).toEqual({
      needed: false,
      reason: "nothing_to_ask",
      offer: [],
      required: [],
      present: [],
      entry: [],
    });
  });

  test("never asked twice for the same policy version, also after a refusal", () => {
    for (const grants of [
      { ads: "granted", perf: "granted" },
      { ads: "declined", perf: "declined" },
      { ads: "withdrawn", perf: "granted" },
    ] as Record<string, GrantState>[]) {
      expect(promptDecision({ ...input, state: answered(3, grants) })).toMatchObject({
        needed: false,
        reason: "answered",
      });
    }
  });

  test("a new policy version is asked again, whatever was answered before", () => {
    for (const grants of [
      { ads: "granted", perf: "granted" },
      { ads: "declined", perf: "declined" },
      { ads: "outdated", perf: "granted" },
    ] as Record<string, GrantState>[]) {
      expect(promptDecision({ ...input, state: answered(2, grants) })).toMatchObject({
        needed: true,
        reason: "new_version",
      });
    }
  });

  test("an expired consent is asked again", () => {
    expect(
      promptDecision({ ...input, state: answered(3, { ads: "expired", perf: "expired" }) }),
    ).toMatchObject({
      needed: true,
      reason: "expired",
    });
  });

  test("the GPC signal: only what is left is asked, and again only when that changes", () => {
    const california = { ...input, jurisdiction: US_CA };
    expect(promptDecision({ ...california, refused: ["ads", "perf"] })).toMatchObject({
      needed: false,
      reason: "nothing_to_ask",
      offer: [],
    });
    expect(promptDecision({ ...california, refused: ["ads"] })).toMatchObject({
      needed: true,
      reason: "never_asked",
      offer: ["perf"],
    });
    const state = answered(3, { perf: "declined" });
    expect(promptDecision({ ...california, refused: ["ads"], state })).toMatchObject({
      needed: false,
    });
    // Only what is unanswered is offered: `perf` was answered for this version.
    expect(promptDecision({ ...california, state })).toMatchObject({
      needed: true,
      reason: "new_declarations",
      offer: ["ads"],
    });
  });

  test("a member who is not an authorised representative is not asked", () => {
    expect(promptDecision({ ...input, kind: "organisation", mayConsent: false })).toMatchObject({
      needed: false,
      reason: "not_authorised",
    });
  });
});
