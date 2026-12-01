import { describe, expect, test } from "vitest";
import {
  computeGrant,
  consentValidityMs,
  consentVersion,
  GRANT_STATES,
  mergeAnswerRecord,
  mergeConsent,
  mergeRecord,
  parseEvent,
  recordRefusal,
  type GrantState,
  type MergePolicy,
  type MergeResult,
  type StoredEvent,
} from "../src/index.ts";
import { at, consented, h, policyOf, snapshots, stored, withdrew } from "./fixtures.ts";

const DEVICE = "device:sub_3kTm";
const ACCOUNT = "person:example/8841";
const YEAR = consentValidityMs();
/** The current time of every test: long after the records that are meant to have expired. */
const NOW = Date.parse(at(0));
const expiry = { now: NOW, validityMs: YEAR };

async function policy(): Promise<MergePolicy & { number: number; root: ReturnType<typeof h> }> {
  return {
    number: 3,
    root: h("e"),
    declarations: await snapshots(
      policyOf([
        "id: account\noptional: false\nowner: person",
        "id: ads\noptional: true\nowner: person\ncategory: marketing",
        "id: perf\noptional: true\nowner: person\ncategory: measurement\nrevision: 2",
        "id: team\noptional: true\nowner: organisation\ncategory: functionality",
      ]),
    ),
  };
}

/**
 * Records that leave one side in `state` for the declaration `perf` (current revision 2), its
 * latest consent record naming policy version `version`.
 */
function side(subject: string, state: GrantState, version: number): StoredEvent[] {
  const options = { subject, version, revision: 2 };
  switch (state) {
    case "none":
      return [consented([], -100, { ...options, declined: ["ads"] })];
    case "declined":
      return [consented([], -100, { ...options, declined: ["perf"] })];
    case "granted":
      return [consented(["perf"], -100, options)];
    case "withdrawn":
      return [consented(["perf"], -100, options), withdrew(["perf"], -50, { subject })];
    case "outdated":
      return [consented(["perf"], -100, { ...options, revision: 1 })];
    case "expired":
      return [consented(["perf"], -100 - YEAR / 1000, options)];
  }
}

function outcome(result: MergeResult): string {
  if (result.status === "conflict") {
    const conflict = result.conflicts.find((entry) => entry.declaration === "perf");
    if (conflict) return conflict.kind;
  }
  return result.carry.some((entry) => entry.declaration === "perf") ? "carried" : "nothing";
}

/** The rules of protocol §7, "Identity merge", written out once more as a table. */
function expected(
  anonymous: GrantState,
  account: GrantState,
  versions: "same" | "different" | "none",
): string {
  if (
    (anonymous === "withdrawn" && account === "granted") ||
    (anonymous === "granted" && account === "withdrawn")
  ) {
    return "withdrawal_against_grant";
  }
  if (anonymous !== "granted" || account === "granted") return "nothing";
  return versions === "different" ? "different_versions" : "carried";
}

describe("mergeConsent (§7, Identity merge)", () => {
  test("the states of the two sides are what the table assumes", async () => {
    const current = await policy();
    for (const state of GRANT_STATES) {
      for (const subject of [DEVICE, ACCOUNT]) {
        expect(
          computeGrant(side(subject, state, 3), { declaration: "perf", currentRevision: 2, expiry })
            .state,
          state,
        ).toBe(state);
      }
    }
    expect(current.declarations.find((entry) => entry.id === "perf")?.revision).toBe(2);
  });

  const cases = GRANT_STATES.flatMap((anonymous) =>
    GRANT_STATES.flatMap((account) =>
      (["same", "different"] as const).map((versions) => [anonymous, account, versions] as const),
    ),
  );

  test.each(cases)(
    "visitor %s, account %s, %s policy version",
    async (anonymous, account, versions) => {
      const result = mergeConsent(
        side(DEVICE, anonymous, 3),
        side(ACCOUNT, account, versions === "same" ? 3 : 2),
        await policy(),
        { expiry },
      );
      expect(outcome(result)).toBe(expected(anonymous, account, versions));
      expect(result.status).toBe(
        ["carried", "nothing"].includes(expected(anonymous, account, versions))
          ? "merged"
          : "conflict",
      );
    },
  );

  test.each(GRANT_STATES)("visitor %s, account without any record", async (anonymous) => {
    const result = mergeConsent(side(DEVICE, anonymous, 3), [], await policy(), { expiry });
    expect(outcome(result)).toBe(expected(anonymous, "none", "none"));
    expect(result.status).toBe("merged");
  });

  test.each(GRANT_STATES)(
    "visitor without any record, account %s: nothing moves",
    async (account) => {
      const result = mergeConsent([], side(ACCOUNT, account, 2), await policy(), { expiry });
      expect(result).toEqual({
        status: "merged",
        carry: [],
        grants: { ads: account === "none" ? "declined" : "none", perf: account },
        answered: null,
      });
    },
  );

  test("same version: grants are merged inclusively, without asking", async () => {
    const visitor = consented(["ads"], -100, { subject: DEVICE, declined: ["perf"], version: 3 });
    const own = consented(["perf"], -90, {
      subject: ACCOUNT,
      declined: ["ads"],
      version: 3,
      revision: 2,
    });
    const result = mergeConsent([visitor], [own], await policy(), { expiry });
    expect(result).toEqual({
      status: "merged",
      carry: [
        {
          declaration: "ads",
          revision: 1,
          version: 3,
          policy: h("e"),
          block: h("b"),
          consent: visitor.id,
          givenAt: at(-100),
        },
      ],
      grants: { ads: "granted", perf: "granted" },
      // The visitor declined `perf`; the account's own grant stands, so nothing is taken over.
      answered: {
        version: 3,
        policy: h("e"),
        at: at(-100),
        presented: ["ads", "perf"],
        declined: [],
      },
    });
  });

  test("a visitor's withdrawal is not carried, and a decline never stands against a grant", async () => {
    const visitor = [
      consented([], -100, { subject: DEVICE, declined: ["ads", "perf"], version: 3 }),
      withdrew(["ads"], -50, { subject: DEVICE }),
    ];
    const own = consented(["perf"], -90, { subject: ACCOUNT, version: 3, revision: 2 });
    const result = mergeConsent(visitor, [own], await policy(), { expiry });
    expect(result).toEqual({
      status: "merged",
      carry: [],
      grants: { ads: "none", perf: "granted" },
      answered: {
        version: 3,
        policy: h("e"),
        at: at(-100),
        presented: ["ads", "perf"],
        declined: [],
      },
    });
  });

  test("never having consented is not a refusal", async () => {
    const visitor = consented(["ads", "perf"], -100, { subject: DEVICE, version: 3, revision: 2 });
    const result = mergeConsent([visitor], [], await policy(), { expiry });
    expect(result.status).toBe("merged");
    expect(result.carry.map((entry) => entry.declaration)).toEqual(["perf"]);
  });

  test("different versions: every grant that would be carried is asked about, the rest is not", async () => {
    const visitor = consented(["ads", "perf"], -100, { subject: DEVICE, version: 3 });
    const visitorPerf = consented(["perf"], -99, { subject: DEVICE, version: 3, revision: 2 });
    const own = consented(["ads"], -500, { subject: ACCOUNT, declined: ["perf"], version: 2 });
    const result = mergeConsent([visitor, visitorPerf], [own], await policy(), { expiry });
    expect(result).toEqual({
      status: "conflict",
      conflicts: [
        {
          declaration: "perf",
          kind: "different_versions",
          anonymous: "granted",
          account: "declined",
        },
      ],
      carry: [],
      answered: {
        version: 3,
        policy: h("e"),
        at: at(-99),
        presented: ["ads", "perf"],
        declined: [],
      },
    });
  });

  test("a withdrawal against a grant is a conflict in both directions, also at the same version", async () => {
    const current = await policy();
    const result = mergeConsent(
      [...side(DEVICE, "withdrawn", 3), consented(["ads"], -40, { subject: DEVICE, version: 3 })],
      [...side(ACCOUNT, "granted", 3), withdrew(["ads"], -30, { subject: ACCOUNT })],
      current,
      { expiry },
    );
    expect(result).toEqual({
      status: "conflict",
      conflicts: [
        {
          declaration: "ads",
          kind: "withdrawal_against_grant",
          anonymous: "granted",
          account: "withdrawn",
        },
        {
          declaration: "perf",
          kind: "withdrawal_against_grant",
          anonymous: "withdrawn",
          account: "granted",
        },
      ],
      carry: [],
      answered: {
        version: 3,
        policy: h("e"),
        at: at(-40),
        presented: ["ads", "perf"],
        declined: [],
      },
    });
  });

  test("required declarations and declarations of an organisation take no part", async () => {
    const visitor = consented(["team", "account"], -100, { subject: DEVICE, version: 3 });
    const result = mergeConsent([visitor], [], await policy(), { expiry });
    expect(result).toEqual({
      status: "merged",
      carry: [],
      grants: { ads: "none", perf: "none" },
      answered: {
        version: 3,
        policy: h("e"),
        at: at(-100),
        presented: ["account", "team"],
        declined: [],
      },
    });
  });

  test("the result does not depend on the order of the records", async () => {
    const current = await policy();
    const visitor = [
      ...side(DEVICE, "withdrawn", 3),
      consented(["ads"], -10, { subject: DEVICE, version: 3 }),
    ];
    const own = side(ACCOUNT, "granted", 3);
    expect(mergeConsent(visitor.toReversed(), own.toReversed(), current, { expiry })).toEqual(
      mergeConsent(visitor, own, current, { expiry }),
    );
  });
});

describe("recording a merge (§7)", () => {
  test("the merge is its own record: it links the two identities and names what is carried", async () => {
    const current = await policy();
    const visitor = consented(["ads"], -100, { subject: DEVICE, version: 3 });
    const before = [consented([], -500, { subject: ACCOUNT, declined: ["ads"], version: 3 })];
    const result = mergeConsent([visitor], before, current, { expiry });
    const input = mergeRecord({
      account: ACCOUNT,
      anonymous: DEVICE,
      result,
      occurredAt: at(0),
      origin: "gate",
    });
    expect(input).toEqual({
      v: 0,
      type: "merged",
      app: "example",
      subject: ACCOUNT,
      actor: ACCOUNT,
      authority: ["consent.manage"],
      occurredAt: at(0),
      origin: "gate",
      from: DEVICE,
      carried: {
        ads: {
          revision: 1,
          version: 3,
          policy: h("e"),
          block: h("b"),
          consent: visitor.id,
          givenAt: at(-100),
        },
      },
      answered: {
        version: 3,
        policy: h("e"),
        at: at(-100),
        presented: ["ads"],
        declined: [],
      },
    });
    expect(parseEvent(input).ok).toBe(true);
    expect(recordRefusal(input)).toBeNull();

    const merged = await stored(input);
    const after = [...before, merged];
    expect(computeGrant(after, { declaration: "ads", currentRevision: 1, expiry })).toMatchObject({
      state: "granted",
      since: at(-100),
    });
    expect(consentVersion(after)).toBe(2);
    expect(before).toHaveLength(1);
  });

  test("a merge that carries nothing still links the identities", async () => {
    const result = mergeConsent([], [], await policy());
    const input = mergeRecord({
      account: ACCOUNT,
      anonymous: DEVICE,
      result,
      occurredAt: at(0),
      origin: "core",
    });
    expect(input.carried).toEqual({});
    expect(parseEvent(input).ok).toBe(true);
  });

  test("a merge links a device to a person, nothing else", async () => {
    const result = mergeConsent([], [], await policy());
    const base = { result, occurredAt: at(0), origin: "gate" as const };
    expect(() => mergeRecord({ ...base, account: DEVICE, anonymous: DEVICE })).toThrow(TypeError);
    expect(() => mergeRecord({ ...base, account: ACCOUNT, anonymous: ACCOUNT })).toThrow(TypeError);
    expect(() => mergeRecord({ ...base, account: "org:example/1", anonymous: DEVICE })).toThrow(
      TypeError,
    );
  });

  test("the confirmed answer is a new consent that supersedes both sides", async () => {
    const current = await policy();
    const visitor = [
      ...side(DEVICE, "withdrawn", 3),
      consented(["ads"], -40, { subject: DEVICE, version: 3 }),
    ];
    const own = [...side(ACCOUNT, "granted", 3), withdrew(["ads"], -30, { subject: ACCOUNT })];
    const result = mergeConsent(visitor, own, current, { expiry });
    if (result.status !== "conflict") throw new Error("Expected conflicts");

    const answer = mergeAnswerRecord({
      account: ACCOUNT,
      conflicts: result.conflicts,
      answers: [
        { declaration: "perf", granted: false },
        { declaration: "ads", granted: true },
      ],
      current,
      proof: h("a"),
      occurredAt: at(1),
      origin: "gate",
      context: { region: "DE" },
    });
    const perf = current.declarations.find((entry) => entry.id === "perf");
    const ads = current.declarations.find((entry) => entry.id === "ads");
    expect(answer).toEqual({
      v: 0,
      type: "consent",
      app: "example",
      subject: ACCOUNT,
      actor: ACCOUNT,
      authority: ["consent.manage"],
      occurredAt: at(1),
      origin: "gate",
      context: { region: "DE" },
      version: 3,
      policy: h("e"),
      offered: {
        ads: { revision: 1, block: ads?.block },
        perf: { revision: 2, block: perf?.block },
      },
      granted: ["ads"],
      presented: ["ads", "perf"],
      proof: h("a"),
    });
    expect(parseEvent(answer).ok).toBe(true);
    expect(recordRefusal(answer, current.declarations)).toBeNull();

    const merged = await stored(
      mergeRecord({
        account: ACCOUNT,
        anonymous: DEVICE,
        result,
        occurredAt: at(0),
        origin: "gate",
      }),
    );
    const after = [...own, merged, await stored(answer)];
    expect(computeGrant(after, { declaration: "ads", currentRevision: 1, expiry }).state).toBe(
      "granted",
    );
    expect(computeGrant(after, { declaration: "perf", currentRevision: 2, expiry }).state).toBe(
      "declined",
    );
    // Asking is over: merging the same two sides again finds nothing to carry and nothing to ask.
    expect(mergeConsent(visitor, after, current, { expiry })).toEqual({
      status: "merged",
      carry: [],
      grants: { ads: "granted", perf: "declined" },
      answered: {
        version: 3,
        policy: h("e"),
        at: at(-40),
        presented: ["ads", "perf"],
        declined: [],
      },
    });
  });

  test("the answers match the conflicts one to one", async () => {
    const current = await policy();
    const result = mergeConsent(
      side(DEVICE, "granted", 3),
      side(ACCOUNT, "withdrawn", 3),
      current,
      { expiry },
    );
    if (result.status !== "conflict") throw new Error("Expected conflicts");
    const base = {
      account: ACCOUNT,
      conflicts: result.conflicts,
      current,
      proof: h("a"),
      occurredAt: at(1),
      origin: "gate" as const,
    };
    expect(() => mergeAnswerRecord({ ...base, answers: [] })).toThrow(TypeError);
    expect(() =>
      mergeAnswerRecord({ ...base, answers: [{ declaration: "ads", granted: true }] }),
    ).toThrow(TypeError);
    expect(() =>
      mergeAnswerRecord({
        ...base,
        answers: [
          { declaration: "perf", granted: true },
          { declaration: "perf", granted: false },
        ],
      }),
    ).toThrow(TypeError);
    expect(() => mergeAnswerRecord({ ...base, conflicts: [], answers: [] })).toThrow(TypeError);
    expect(() =>
      mergeAnswerRecord({
        ...base,
        account: DEVICE,
        answers: [{ declaration: "perf", granted: true }],
      }),
    ).toThrow(TypeError);
    expect(() =>
      mergeAnswerRecord({
        ...base,
        current: { ...current, declarations: [] },
        answers: [{ declaration: "perf", granted: true }],
      }),
    ).toThrow(TypeError);
  });
});
