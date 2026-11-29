import { describe, expect, test } from "vitest";
import {
  computeGrant,
  entitled,
  INSTRUMENTS,
  type EntitlementInput,
  type Instrument,
} from "../src/index.ts";
import { grantEvent } from "./fixtures.ts";

function purpose(instrument: Instrument, revision = 2): EntitlementInput["purpose"] {
  return { id: "example/p", instrument, revision };
}

function input(
  instrument: Instrument,
  subject: EntitlementInput["subject"],
  rest: Partial<EntitlementInput> = {},
): EntitlementInput {
  return { purpose: purpose(instrument), enabled: true, documentRevision: 5, subject, ...rest };
}

const person = { kind: "person" } as const;
const org = { kind: "organisation" } as const;
const granted = { state: "granted", revision: 2 } as const;

describe("entitled (§8): preconditions", () => {
  test("the purpose must be in the published manifest", () => {
    expect(entitled({ purpose: null, enabled: true, subject: person })).toEqual({
      entitled: false,
      reason: "purpose_unknown",
    });
  });

  test("the deployment must have the purpose enabled", () => {
    for (const instrument of INSTRUMENTS) {
      expect(
        entitled(input(instrument, { ...person, grant: granted }, { enabled: false })),
      ).toEqual({
        entitled: false,
        reason: "purpose_disabled",
      });
    }
  });

  test("an unknown purpose is reported before a disabled one", () => {
    expect(entitled({ purpose: null, enabled: false, subject: person }).reason).toBe(
      "purpose_unknown",
    );
  });
});

describe("entitled (§8): the seven instruments", () => {
  test("covers every instrument of the glossary", () => {
    expect(INSTRUMENTS).toHaveLength(7);
  });

  describe("consent: the grant is granted at the current revision", () => {
    test("granted at the current revision", () => {
      expect(entitled(input("consent", { ...person, grant: granted }))).toEqual({
        entitled: true,
        reason: "ok",
      });
    });

    test.each([
      [undefined, "consent_missing"],
      [{ state: "none" }, "consent_missing"],
      [{ state: "outdated", revision: 1 }, "consent_outdated"],
      [{ state: "granted", revision: 1 }, "consent_outdated"],
      [{ state: "granted" }, "consent_outdated"],
      [{ state: "withdrawn", revision: 2 }, "consent_withdrawn"],
      [{ state: "objected", revision: 2 }, "consent_withdrawn"],
    ] as const)("%j: %s", (grant, reason) => {
      expect(entitled(input("consent", { ...person, grant }))).toEqual({
        entitled: false,
        reason,
        party: "subject",
      });
    });

    test("works for devices and organisations as subjects", () => {
      expect(entitled(input("consent", { kind: "device", grant: granted })).entitled).toBe(true);
      expect(entitled(input("consent", { ...org, grant: granted })).entitled).toBe(true);
      expect(entitled(input("consent", { kind: "device" })).entitled).toBe(false);
    });

    test("with computeGrant: a breaking change invalidates the grant", () => {
      const events = [grantEvent("granted", 0, { revision: 1 })];
      const before = computeGrant(events, { currentRevision: 1 });
      const after = computeGrant(events, { currentRevision: 2 });
      expect(
        entitled({
          ...input("consent", { ...person, grant: before }),
          purpose: purpose("consent", 1),
        }).entitled,
      ).toBe(true);
      expect(entitled(input("consent", { ...person, grant: after }))).toMatchObject({
        entitled: false,
        reason: "consent_outdated",
      });
    });
  });

  describe("contract: terms accepted at their current revision", () => {
    test("accepted at the current revision", () => {
      expect(entitled(input("contract", { ...person, acceptedRevision: 5 }))).toEqual({
        entitled: true,
        reason: "ok",
      });
    });

    test("never accepted", () => {
      for (const acceptedRevision of [undefined, null]) {
        expect(entitled(input("contract", { ...person, acceptedRevision }))).toEqual({
          entitled: false,
          reason: "terms_not_accepted",
          party: "subject",
        });
      }
    });

    test("accepted at another revision", () => {
      expect(entitled(input("contract", { ...person, acceptedRevision: 4 }))).toEqual({
        entitled: false,
        reason: "terms_outdated",
        party: "subject",
      });
    });

    test("without a known document revision acceptance cannot hold", () => {
      expect(
        entitled(
          input("contract", { ...person, acceptedRevision: 5 }, { documentRevision: undefined }),
        ).reason,
      ).toBe("terms_outdated");
    });

    test("a grant does not replace acceptance", () => {
      expect(entitled(input("contract", { ...person, grant: granted })).entitled).toBe(false);
    });
  });

  describe.each(["legitimate_interest", "source_terms"] as const)(
    "%s: no objected state",
    (instrument) => {
      test.each([
        undefined,
        { state: "none" },
        { state: "granted", revision: 1 },
        { state: "outdated" },
        { state: "withdrawn" },
      ] as const)("entitled with grant %j", (grant) => {
        expect(entitled(input(instrument, { ...person, grant }))).toEqual({
          entitled: true,
          reason: "ok",
        });
      });

      test("not entitled when objected", () => {
        expect(entitled(input(instrument, { ...person, grant: { state: "objected" } }))).toEqual({
          entitled: false,
          reason: "objected",
          party: "subject",
        });
      });
    },
  );

  describe.each(["processor_agreement", "confidentiality_terms"] as const)(
    "%s: the organisation accepted the document at its current revision",
    (instrument) => {
      test("an organisation subject that accepted", () => {
        expect(entitled(input(instrument, { ...org, acceptedRevision: 5 }))).toEqual({
          entitled: true,
          reason: "ok",
        });
      });

      test("an organisation subject that never accepted, or at another revision", () => {
        expect(entitled(input(instrument, org))).toEqual({
          entitled: false,
          reason: "organisation_not_accepted",
          party: "subject",
        });
        expect(entitled(input(instrument, { ...org, acceptedRevision: 4 }))).toEqual({
          entitled: false,
          reason: "organisation_acceptance_outdated",
          party: "subject",
        });
      });

      test("a person within an organisation that accepted", () => {
        expect(
          entitled(input(instrument, person, { organisation: { acceptedRevision: 5 } })),
        ).toEqual({ entitled: true, reason: "ok" });
      });

      test("the person's own acceptance does not stand in for the organisation's", () => {
        expect(
          entitled(
            input(
              instrument,
              { ...person, acceptedRevision: 5 },
              { organisation: { acceptedRevision: 4 } },
            ),
          ),
        ).toEqual({
          entitled: false,
          reason: "organisation_acceptance_outdated",
          party: "organisation",
        });
      });

      test("a person or device without an organisation", () => {
        expect(entitled(input(instrument, { ...person, acceptedRevision: 5 }))).toEqual({
          entitled: false,
          reason: "organisation_required",
        });
        expect(entitled(input(instrument, { kind: "device" })).reason).toBe(
          "organisation_required",
        );
      });
    },
  );

  describe("legal_obligation: always", () => {
    test.each(["device", "person", "organisation"] as const)("for a %s", (kind) => {
      expect(entitled(input("legal_obligation", { kind }))).toEqual({
        entitled: true,
        reason: "ok",
      });
    });

    test("even when objected or withdrawn", () => {
      expect(
        entitled(input("legal_obligation", { ...person, grant: { state: "objected" } })).entitled,
      ).toBe(true);
    });

    test("but not when the purpose is disabled or unknown", () => {
      expect(entitled(input("legal_obligation", person, { enabled: false })).entitled).toBe(false);
    });
  });
});

describe("entitled (§8): a person acting within an organisation", () => {
  test("consent: both the organisation's and the person's grant must hold", () => {
    const both = input(
      "consent",
      { ...person, grant: granted },
      { organisation: { grant: granted } },
    );
    expect(entitled(both)).toEqual({ entitled: true, reason: "ok" });
  });

  test("consent: an organisation's grant never replaces a person's consent", () => {
    expect(entitled(input("consent", person, { organisation: { grant: granted } }))).toEqual({
      entitled: false,
      reason: "consent_missing",
      party: "subject",
    });
  });

  test("consent: the person's grant does not replace the organisation's", () => {
    expect(entitled(input("consent", { ...person, grant: granted }, { organisation: {} }))).toEqual(
      { entitled: false, reason: "consent_missing", party: "organisation" },
    );
    expect(
      entitled(
        input(
          "consent",
          { ...person, grant: granted },
          { organisation: { grant: { state: "withdrawn", revision: 2 } } },
        ),
      ),
    ).toEqual({ entitled: false, reason: "consent_withdrawn", party: "organisation" });
  });

  test("contract: both must have accepted at the current revision", () => {
    const organisation = { acceptedRevision: 5 };
    expect(
      entitled(input("contract", { ...person, acceptedRevision: 5 }, { organisation })).entitled,
    ).toBe(true);
    expect(entitled(input("contract", person, { organisation }))).toEqual({
      entitled: false,
      reason: "terms_not_accepted",
      party: "subject",
    });
    expect(
      entitled(
        input(
          "contract",
          { ...person, acceptedRevision: 5 },
          { organisation: { acceptedRevision: 4 } },
        ),
      ),
    ).toEqual({ entitled: false, reason: "terms_outdated", party: "organisation" });
  });

  test("legitimate interest: neither may have objected", () => {
    const objected = { grant: { state: "objected" } } as const;
    expect(entitled(input("legitimate_interest", person, { organisation: {} })).entitled).toBe(
      true,
    );
    expect(entitled(input("legitimate_interest", person, { organisation: objected }))).toEqual({
      entitled: false,
      reason: "objected",
      party: "organisation",
    });
    expect(
      entitled(input("source_terms", { ...person, ...objected }, { organisation: {} })),
    ).toEqual({ entitled: false, reason: "objected", party: "subject" });
  });

  test("legal obligation: always", () => {
    expect(entitled(input("legal_obligation", person, { organisation: {} })).entitled).toBe(true);
  });

  test("an organisation given for an organisation subject is ignored", () => {
    expect(
      entitled(input("consent", { ...org, grant: granted }, { organisation: {} })).entitled,
    ).toBe(true);
  });
});
