import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  answersOf,
  computeConsentState,
  computeGrant,
  consentAskAgain,
  ConsentStateSchema,
  DEFAULT_ASK_AGAIN_LEAD,
  grantExpiry,
  isAskAgainDue,
  mergeConsent,
  mergeRecord,
  parseEvent,
  presentedFor,
  promptDecision,
  recordRefusal,
  refreshConsentState,
  signPageToken,
  generateEd25519KeyPair,
  exportPublicJwk,
  verifyPageToken,
  type ConsentState,
  type StoredEvent,
} from "../src/index.ts";
import { at, consented, DE, h, policyOf, snapshots, stored, withdrew } from "./fixtures.ts";

const DEVICE = "device:sub_3kTm";
const ACCOUNT = "person:example/8841";
const DAY = 86_400_000;
const T0 = Date.parse(at(0));

async function declarations() {
  return snapshots(
    policyOf([
      "id: account\noptional: false\nowner: person",
      "id: ads\noptional: true\nowner: person\ncategory: marketing",
      "id: perf\noptional: true\nowner: person\ncategory: measurement",
      "id: terms\noptional: false\nowner: person\nzones: /portal/*",
    ]),
  );
}

describe("two periods: asking again, and expiry (§7)", () => {
  test("the defaults are twelve months and ninety days", () => {
    expect(DEFAULT_ASK_AGAIN_LEAD).toBe("P90D");
    expect(grantExpiry({}, T0)).toEqual({
      now: T0,
      validityMs: 365 * DAY,
      askAgainLeadMs: 90 * DAY,
    });
    expect(grantExpiry({ validity: "P30D", askAgainLead: "P7D" }, T0)).toMatchObject({
      validityMs: 30 * DAY,
      askAgainLeadMs: 7 * DAY,
    });
    expect(() => grantExpiry({ askAgainLead: "soon" }, T0)).toThrow(TypeError);
  });

  test("from validity minus lead on the party is asked again; the consent counts until expiry", () => {
    const given = at(0);
    const due = T0 + 275 * DAY;
    expect(consentAskAgain(given, due - 1)).toBe(false);
    expect(consentAskAgain(given, due)).toBe(true);
    expect(consentAskAgain(given, T0 + 365 * DAY - 1)).toBe(true);
    // Once it has expired it is not "still counting".
    expect(consentAskAgain(given, T0 + 365 * DAY)).toBe(false);
    expect(consentAskAgain(given, T0 + 25 * DAY, "P30D", "P7D")).toBe(true);
    // Without a lead the party is asked only after the expiry.
    expect(isAskAgainDue(given, { now: T0 + 364 * DAY, validityMs: 365 * DAY })).toBe(false);
  });

  test("the grant stays granted and says that it is due", () => {
    const record = consented(["ads"], 0);
    const grant = (days: number) =>
      computeGrant([record], {
        declaration: "ads",
        currentRevision: 1,
        expiry: grantExpiry({}, T0 + days * DAY),
      });
    expect(grant(274)).toMatchObject({ state: "granted" });
    expect(grant(274).askAgain).toBeUndefined();
    expect(grant(275)).toMatchObject({ state: "granted", askAgain: true });
    expect(grant(364)).toMatchObject({ state: "granted", askAgain: true });
    expect(grant(365).state).toBe("expired");
    expect(grant(365).askAgain).toBeUndefined();
    // Without an expiry nothing is due.
    expect(
      computeGrant([record], { declaration: "ads", currentRevision: 1 }).askAgain,
    ).toBeUndefined();
  });

  test("a state from a cookie is refreshed both ways", async () => {
    const state = await computeConsentState({
      subject: ACCOUNT,
      events: [consented(["ads"], 0, { declined: ["perf"], version: 3 })],
      version: { number: 3, declarations: await declarations() },
      expiry: grantExpiry({}, T0),
    });
    expect(state.grants["ads"]).toEqual({ state: "granted", revision: 1, since: at(0) });
    const due = refreshConsentState(state, grantExpiry({}, T0 + 300 * DAY));
    expect(due.grants["ads"]).toEqual({
      state: "granted",
      revision: 1,
      since: at(0),
      askAgain: true,
    });
    expect(due.grants["perf"]).toEqual({ state: "declined" });
    expect(v.is(ConsentStateSchema, due)).toBe(true);
    // The flag follows the clock and the settings: a longer validity takes it away again.
    expect(
      refreshConsentState(due, grantExpiry({ validity: "P2Y" }, T0 + 300 * DAY)).grants["ads"],
    ).toEqual({ state: "granted", revision: 1, since: at(0) });
    expect(refreshConsentState(due, grantExpiry({}, T0 + 365 * DAY)).grants["ads"]).toEqual({
      state: "expired",
      revision: 1,
      since: at(0),
    });
  });

  test("the prompt asks again for what is due, and the answer starts a new validity", async () => {
    const all = await declarations();
    const first = consented(["ads"], 0, { declined: ["perf"], version: 3 });
    const ask = async (events: StoredEvent[], days: number) =>
      promptDecision({
        declarations: all,
        policyVersion: 3,
        kind: "person",
        jurisdiction: DE,
        state: await computeConsentState({
          subject: ACCOUNT,
          events,
          version: { number: 3, declarations: all },
          expiry: grantExpiry({}, T0 + days * DAY),
        }),
      });
    expect(await ask([first], 100)).toMatchObject({ needed: false, reason: "answered" });
    // Only the grant is due. What was declined for this version is not asked again.
    expect(await ask([first], 300)).toMatchObject({
      needed: true,
      reason: "ask_again",
      offer: ["ads"],
    });
    expect(await ask([first], 365)).toMatchObject({ needed: true, reason: "expired" });
    const again = consented(["ads"], 300 * 86_400, { version: 3 });
    expect(await ask([first, again], 301)).toMatchObject({ needed: false, reason: "answered" });
    expect(await ask([first, again], 300 + 275)).toMatchObject({ reason: "ask_again" });
  });
});

describe("what a party was presented with (§7)", () => {
  test("a consent record states it, required declarations included", async () => {
    const zone = consented([], 10, { version: 3, required: ["terms"] });
    expect(zone.offered).toEqual({});
    expect(zone.presented).toEqual(["terms"]);
    const { id: _id, ...input } = zone;
    expect(parseEvent(input).ok).toBe(true);
    const all = await declarations();
    expect(recordRefusal(input, all)).toBeNull();
    // Presented must be declarations of the version; an optional one is never shown without a box.
    expect(recordRefusal({ ...input, presented: ["nothing"] }, all)).toBe("unknown_declaration");
    expect(recordRefusal({ ...input, presented: ["ads", "terms"] }, all)).toBe(
      "presented_not_offered",
    );
  });

  test("the state lists what was presented for the version in force", async () => {
    const events = [
      consented(["ads"], 0, { version: 2, declined: ["perf"] }),
      consented(["ads"], 10, { version: 3 }),
      consented([], 20, { version: 3, required: ["terms"] }),
      withdrew(["ads"], 30),
    ];
    expect(presentedFor(events, 3)).toEqual(["ads", "terms"]);
    expect(presentedFor(events, 2)).toEqual(["ads", "perf"]);
    expect(presentedFor(events, 9)).toEqual([]);
    expect(answersOf(events).map((answer) => [answer.version, answer.at])).toEqual([
      [2, at(0)],
      [3, at(10)],
      [3, at(20)],
    ]);
    const state = await computeConsentState({
      subject: ACCOUNT,
      events,
      version: { number: 3, declarations: await declarations() },
    });
    expect(state.presented).toEqual(["ads", "terms"]);
    expect(state.answered).toEqual({ version: 3, at: at(20) });
    const none = await computeConsentState({ subject: ACCOUNT, events, version: null });
    expect(none.presented).toEqual([]);
  });

  test("what was erased was never presented", async () => {
    const erasure = await stored({
      v: 0,
      type: "request_erasure",
      app: "example",
      subject: ACCOUNT,
      occurredAt: at(40),
      origin: "core",
      request: "req_1",
      deadline: at(1000),
    });
    const completed = await stored({
      v: 0,
      type: "request_completed",
      app: "example",
      subject: ACCOUNT,
      occurredAt: at(50),
      origin: "core",
      request: "req_1",
    });
    const events = [consented(["ads"], 0, { version: 3 }), erasure, completed];
    expect(presentedFor(events, 3)).toEqual([]);
    expect(
      presentedFor([...events, consented([], 60, { version: 3, declined: ["perf"] })], 3),
    ).toEqual(["perf"]);
  });

  test("the page token names what the page presents", async () => {
    const keys = await generateEd25519KeyPair();
    const jwk = await exportPublicJwk(keys.publicKey);
    const token = await signPageToken(
      {
        issuer: "https://www.example",
        surface: "consent_page",
        version: 3,
        root: h("e"),
        offered: ["perf", "ads"],
        presented: ["terms", "perf", "ads"],
        now: T0,
      },
      { privateKey: keys.privateKey, kid: jwk.kid },
    );
    const claims = await verifyPageToken(token, { keys: [jwk] }, { now: T0 });
    expect(claims.off).toEqual(["ads", "perf"]);
    expect(claims.pre).toEqual(["ads", "perf", "terms"]);
  });
});

describe("a merge carries the answered version (§7)", () => {
  const policy = async () => ({ number: 3, root: h("e"), declarations: await declarations() });

  test("what the visitor declined stays declined, and the account is not asked again", async () => {
    const current = await policy();
    const visitor = consented(["ads"], -100, { subject: DEVICE, declined: ["perf"], version: 3 });
    const result = mergeConsent([visitor], [], current);
    expect(result.status).toBe("merged");
    expect(result.carry.map((entry) => entry.declaration)).toEqual(["ads"]);
    expect(result.answered).toEqual({
      version: 3,
      policy: h("e"),
      at: at(-100),
      presented: ["ads", "perf"],
      declined: ["perf"],
    });
    const input = mergeRecord({
      account: ACCOUNT,
      anonymous: DEVICE,
      result,
      occurredAt: at(0),
      origin: "gate",
    });
    expect(input.answered).toEqual(result.answered);
    expect(parseEvent(input).ok).toBe(true);

    const records = [await stored(input)];
    expect(computeGrant(records, { declaration: "perf", currentRevision: 1 }).state).toBe(
      "declined",
    );
    expect(computeGrant(records, { declaration: "ads", currentRevision: 1 }).state).toBe("granted");
    const state = await computeConsentState({
      subject: ACCOUNT,
      events: records,
      version: current,
    });
    expect(state.answered).toEqual({ version: 3, at: at(-100) });
    expect(state.presented).toEqual(["ads", "perf"]);
    expect(
      promptDecision({
        declarations: current.declarations,
        policyVersion: 3,
        kind: "person",
        jurisdiction: DE,
        state,
      }),
    ).toMatchObject({ needed: false, reason: "answered" });
  });

  test("answered an old version is not the same as never answered anything", async () => {
    const current = await policy();
    const ask = (state: ConsentState) =>
      promptDecision({
        declarations: current.declarations,
        policyVersion: 3,
        kind: "person",
        jurisdiction: DE,
        state,
      }).reason;
    const merged = async (visitor: StoredEvent[]) => {
      const result = mergeConsent(visitor, [], current);
      const record = await stored(
        mergeRecord({
          account: ACCOUNT,
          anonymous: DEVICE,
          result,
          occurredAt: at(0),
          origin: "gate",
        }),
      );
      return computeConsentState({ subject: ACCOUNT, events: [record], version: current });
    };
    const old = await merged([
      consented([], -100, { subject: DEVICE, declined: ["ads", "perf"], version: 2 }),
    ]);
    expect(old.answered).toEqual({ version: 2, at: at(-100) });
    expect(old.presented).toEqual([]);
    expect(ask(old)).toBe("new_version");
    const never = await merged([]);
    expect(never.answered).toBeNull();
    expect(ask(never)).toBe("never_asked");
  });

  test("a decline is taken over only where the account has no standing answer", async () => {
    const current = await policy();
    const visitor = consented([], -100, { subject: DEVICE, declined: ["ads", "perf"], version: 3 });
    const own = [
      consented(["ads"], -500, { subject: ACCOUNT, version: 3 }),
      consented(["perf"], -400, { subject: ACCOUNT, version: 3 }),
      withdrew(["perf"], -300, { subject: ACCOUNT }),
    ];
    const result = mergeConsent([visitor], own, current);
    expect(result).toMatchObject({
      status: "merged",
      carry: [],
      grants: { ads: "granted", perf: "withdrawn" },
      answered: { declined: [] },
    });
  });

  test("only declines of the answered version are taken over, and a withdrawal is not", async () => {
    const current = await policy();
    const visitor = [
      consented([], -300, { subject: DEVICE, declined: ["perf"], version: 2 }),
      consented(["ads"], -200, { subject: DEVICE, version: 3 }),
      withdrew(["ads"], -100, { subject: DEVICE }),
    ];
    const result = mergeConsent(visitor, [], current);
    expect(result.answered).toEqual({
      version: 3,
      policy: h("e"),
      at: at(-200),
      presented: ["ads"],
      declined: [],
    });
    expect(result.carry).toEqual([]);
  });

  test("with conflicts the merge record still carries the answer", async () => {
    const current = await policy();
    const visitor = consented(["ads"], -100, { subject: DEVICE, declined: ["perf"], version: 3 });
    const own = consented(["perf"], -500, { subject: ACCOUNT, declined: ["ads"], version: 2 });
    const result = mergeConsent([visitor], [own], current);
    expect(result).toMatchObject({
      status: "conflict",
      conflicts: [{ declaration: "ads", kind: "different_versions" }],
      // The account's own grant of `perf` stands against the visitor's decline.
      answered: { version: 3, presented: ["ads", "perf"], declined: [] },
    });
  });

  test("the merge record is strict about the answer", async () => {
    const result = mergeConsent(
      [consented(["ads"], -100, { subject: DEVICE, declined: ["perf"], version: 3 })],
      [],
      await policy(),
    );
    const input = mergeRecord({
      account: ACCOUNT,
      anonymous: DEVICE,
      result,
      occurredAt: at(0),
      origin: "gate",
    });
    const answered = input.answered;
    if (!answered) throw new Error("Expected an answer");
    // Declined is among the presented, and never also carried.
    expect(parseEvent({ ...input, answered: { ...answered, declined: ["other"] } }).ok).toBe(false);
    expect(parseEvent({ ...input, answered: { ...answered, declined: ["ads", "perf"] } }).ok).toBe(
      false,
    );
    expect(parseEvent({ ...input, answered: { ...answered, note: "x" } }).ok).toBe(false);
    const { policy: _policy, ...withoutRoot } = answered;
    expect(parseEvent({ ...input, answered: withoutRoot }).ok).toBe(false);
  });

  test("an account that answered through an earlier merge has a version of its own", async () => {
    const current = await policy();
    const first = mergeConsent(
      [consented([], -100, { subject: DEVICE, declined: ["ads", "perf"], version: 2 })],
      [],
      current,
    );
    const record = await stored(
      mergeRecord({
        account: ACCOUNT,
        anonymous: DEVICE,
        result: first,
        occurredAt: at(-50),
        origin: "gate",
      }),
    );
    // The second visitor answered version 3: the versions differ, so its grant is asked about.
    const second = mergeConsent(
      [consented(["ads"], -10, { subject: "device:other", version: 3 })],
      [record],
      current,
    );
    expect(second).toMatchObject({
      status: "conflict",
      conflicts: [{ declaration: "ads", kind: "different_versions", account: "declined" }],
    });
  });
});
