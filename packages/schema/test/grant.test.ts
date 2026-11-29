import { describe, expect, test } from "vitest";
import {
  computeAcceptance,
  computeGrant,
  computeGrants,
  DEFAULT_SKEW_WINDOW_MS,
  type Hash,
  type StoredEvent,
} from "../src/index.ts";
import { grantEvent, h, prng, shuffle } from "./fixtures.ts";

const MIN = 60;
const current = { currentRevision: 1 };

function state(events: StoredEvent[], options = current): string {
  return computeGrant(events, options).state;
}

describe("computeGrant (§6, State)", () => {
  test("the default skew window is 5 minutes", () => {
    expect(DEFAULT_SKEW_WINDOW_MS).toBe(300_000);
  });

  test("no events: none", () => {
    expect(computeGrant([], current)).toEqual({ state: "none" });
  });

  test("rule 1: only granted, withdrawn and objected events count", () => {
    const other: StoredEvent = {
      id: h("9"),
      v: 0,
      type: "notice_shown",
      subject: "person:example/8841",
      document: "privacy_notice",
      policy: h("e"),
      occurredAt: "2026-11-28T18:00:00.000Z",
      origin: "app",
    };
    expect(state([other])).toBe("none");
    expect(state([grantEvent("granted", 0), other])).toBe("granted");
  });

  test("rule 3: the last event decides", () => {
    const granted = grantEvent("granted", 0);
    const withdrawn = grantEvent("withdrawn", 10 * MIN);
    const regranted = grantEvent("granted", 20 * MIN);
    expect(state([granted])).toBe("granted");
    expect(state([granted, withdrawn])).toBe("withdrawn");
    expect(state([granted, withdrawn, regranted])).toBe("granted");
    expect(state([grantEvent("granted", 0), grantEvent("objected", 10 * MIN)])).toBe("objected");
  });

  test("the result names the deciding event", () => {
    const granted = grantEvent("granted", 0);
    const withdrawn = grantEvent("withdrawn", 10 * MIN);
    expect(computeGrant([withdrawn, granted], current)).toEqual({
      state: "withdrawn",
      revision: 1,
      event: withdrawn.id,
      occurredAt: withdrawn.occurredAt,
    });
  });

  test("rule 2: order is by occurredAt, not by arrival", () => {
    const withdrawn = grantEvent("withdrawn", 0);
    const granted = grantEvent("granted", 10 * MIN);
    expect(state([granted, withdrawn])).toBe("granted");
    expect(state([withdrawn, granted])).toBe("granted");
  });

  test("rule 2: equal times are ordered by id", () => {
    const first = grantEvent("granted", 0, { id: h("1"), revision: 1 });
    const second = grantEvent("granted", 0, { id: h("2"), revision: 2 });
    expect(computeGrant([second, first], { currentRevision: 2 }).event).toBe(h("2"));
    expect(computeGrant([first, second], { currentRevision: 2 }).state).toBe("granted");
    expect(computeGrant([first, second], { currentRevision: 1 }).state).toBe("outdated");
  });

  describe("rule 3: the skew window", () => {
    test("a withdrawal within the window of a later grant wins", () => {
      const withdrawn = grantEvent("withdrawn", 0);
      const granted = grantEvent("granted", 4 * MIN);
      expect(computeGrant([withdrawn, granted], current)).toMatchObject({
        state: "withdrawn",
        event: withdrawn.id,
      });
    });

    test("an objection within the window of a later grant wins", () => {
      expect(state([grantEvent("objected", 0), grantEvent("granted", MIN)])).toBe("objected");
    });

    test("the window is inclusive: exactly 5 minutes still loses, one millisecond more wins", () => {
      const withdrawn = grantEvent("withdrawn", 0);
      const atEdge = grantEvent("granted", 5 * MIN);
      const after = {
        ...grantEvent("granted", 5 * MIN),
        occurredAt: "2026-11-28T17:05:00.001Z",
      } satisfies StoredEvent;
      expect(state([withdrawn, atEdge])).toBe("withdrawn");
      expect(state([withdrawn, after])).toBe("granted");
    });

    test("outside the window the later grant decides", () => {
      expect(state([grantEvent("withdrawn", 0), grantEvent("granted", 6 * MIN)])).toBe("granted");
    });

    test("at the same instant the withdrawal wins whatever the ids", () => {
      expect(
        state([
          grantEvent("granted", 0, { id: h("1") }),
          grantEvent("withdrawn", 0, { id: h("2") }),
        ]),
      ).toBe("withdrawn");
      expect(
        state([
          grantEvent("granted", 0, { id: h("2") }),
          grantEvent("withdrawn", 0, { id: h("1") }),
        ]),
      ).toBe("withdrawn");
    });

    test("an earlier grant stays overridden by the withdrawal", () => {
      const events = [
        grantEvent("granted", -10 * MIN),
        grantEvent("withdrawn", 0),
        grantEvent("granted", 2 * MIN),
      ];
      expect(state(events)).toBe("withdrawn");
    });

    test("a grant beyond the window decides even after a grant inside it", () => {
      const events = [
        grantEvent("withdrawn", 0),
        grantEvent("granted", 2 * MIN),
        grantEvent("granted", 10 * MIN),
      ];
      expect(state(events)).toBe("granted");
    });

    test("the window is measured from the nearest preceding withdrawal", () => {
      const events = [
        grantEvent("withdrawn", 0),
        grantEvent("objected", 4 * MIN),
        grantEvent("granted", 8 * MIN),
      ];
      expect(computeGrant(events, current)).toMatchObject({ state: "objected" });
    });

    test("the window does not protect a grant from a later withdrawal", () => {
      expect(state([grantEvent("granted", 0), grantEvent("withdrawn", MIN)])).toBe("withdrawn");
    });

    test("the window is configurable", () => {
      const events = [grantEvent("withdrawn", 0), grantEvent("granted", 4 * MIN)];
      expect(state(events, { currentRevision: 1 })).toBe("withdrawn");
      expect(computeGrant(events, { currentRevision: 1, skewWindowMs: 60_000 }).state).toBe(
        "granted",
      );
      expect(computeGrant(events, { currentRevision: 1, skewWindowMs: 3_600_000 }).state).toBe(
        "withdrawn",
      );
    });
  });

  describe("rule 4: revisions", () => {
    test("a grant counts only at the current revision", () => {
      const granted = grantEvent("granted", 0, { revision: 1 });
      expect(computeGrant([granted], { currentRevision: 1 }).state).toBe("granted");
      expect(computeGrant([granted], { currentRevision: 2 })).toEqual({
        state: "outdated",
        revision: 1,
        event: granted.id,
        occurredAt: granted.occurredAt,
      });
    });

    test("a grant for a newer revision than the current one does not count either", () => {
      expect(state([grantEvent("granted", 0, { revision: 3 })], { currentRevision: 2 })).toBe(
        "outdated",
      );
    });

    test("a new grant at the current revision restores the state", () => {
      const events = [
        grantEvent("granted", 0, { revision: 1 }),
        grantEvent("granted", 10 * MIN, { revision: 2 }),
      ];
      expect(state(events, { currentRevision: 2 })).toBe("granted");
    });

    test("an older grant at the current revision does not count when a later grant decides", () => {
      const events = [
        grantEvent("granted", 0, { revision: 2 }),
        grantEvent("granted", 10 * MIN, { revision: 1 }),
      ];
      expect(state(events, { currentRevision: 2 })).toBe("outdated");
    });

    test("withdrawals and objections hold across revisions", () => {
      expect(state([grantEvent("withdrawn", 0, { revision: 1 })], { currentRevision: 2 })).toBe(
        "withdrawn",
      );
      expect(state([grantEvent("objected", 0, { revision: 1 })], { currentRevision: 2 })).toBe(
        "objected",
      );
    });
  });

  test("an event that arrives twice counts once", () => {
    const granted = grantEvent("granted", 0);
    expect(computeGrant([granted, { ...granted }], current)).toEqual(
      computeGrant([granted], current),
    );
  });

  test("subject and purpose filters", () => {
    const events = [
      grantEvent("granted", 0),
      grantEvent("withdrawn", 10 * MIN, { subject: "person:example/1" }),
      grantEvent("objected", 20 * MIN, { purpose: "example/analytics" }),
    ];
    expect(
      computeGrant(events, {
        currentRevision: 1,
        subject: "person:example/8841",
        purpose: "example/newsletter",
      }).state,
    ).toBe("granted");
    expect(computeGrant(events, { currentRevision: 1, subject: "person:example/1" }).state).toBe(
      "withdrawn",
    );
    expect(computeGrant(events, { currentRevision: 1, purpose: "example/analytics" }).state).toBe(
      "objected",
    );
  });

  describe("determinism: the same set of events gives the same state in any arrival order", () => {
    const types = ["granted", "withdrawn", "objected"] as const;

    function randomEvents(random: () => number, count: number): StoredEvent[] {
      return Array.from({ length: count }, (_unused, index) =>
        grantEvent(
          types[Math.floor(random() * 3)] ?? "granted",
          // Times cluster so that ties and skew-window cases are frequent.
          Math.floor(random() * 8) * 150,
          {
            id: `sha256:${Math.floor(random() * 2 ** 32)
              .toString(16)
              .padStart(8, "0")}${index.toString(16).padStart(56, "0")}` as Hash,
            revision: 1 + Math.floor(random() * 2),
          },
        ),
      );
    }

    test("200 random sets, each in 20 random orders", () => {
      const random = prng(20261128);
      const seen = new Set<string>();
      for (let round = 0; round < 200; round++) {
        const events = randomEvents(random, 1 + Math.floor(random() * 9));
        const options = { currentRevision: 1 + (round % 2), skewWindowMs: 300_000 };
        const expected = computeGrant(events, options);
        seen.add(expected.state);
        for (let order = 0; order < 20; order++) {
          expect(computeGrant(shuffle(events, random), options)).toEqual(expected);
        }
        expect(computeGrant(events.toReversed(), options)).toEqual(expected);
        expect(computeGrant([...events, ...shuffle(events, random)], options)).toEqual(expected);
      }
      // The generator reaches every state, so the property is not vacuous.
      expect([...seen].toSorted()).toEqual(["granted", "objected", "outdated", "withdrawn"]);
    });

    test("agrees with a direct reading of the rules", () => {
      const random = prng(7);
      for (let round = 0; round < 300; round++) {
        const events = randomEvents(random, 1 + Math.floor(random() * 7));
        const ordered = events.toSorted(
          (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || (a.id < b.id ? -1 : 1),
        );
        // A grant is void if any withdrawal or objection precedes it within the window.
        const valid = ordered.filter(
          (candidate, index) =>
            candidate.type !== "granted" ||
            !ordered
              .slice(0, index)
              .some(
                (other) =>
                  other.type !== "granted" &&
                  Date.parse(candidate.occurredAt) - Date.parse(other.occurredAt) <= 300_000,
              ),
        );
        const decider = valid.at(-1);
        expect(computeGrant(shuffle(events, random), current).event).toBe(decider?.id);
      }
    });
  });
});

describe("computeGrants", () => {
  test("groups by subject and purpose and uses each purpose's revision", () => {
    const events = [
      grantEvent("granted", 0),
      grantEvent("granted", 0, { purpose: "example/analytics", revision: 1 }),
      grantEvent("withdrawn", 10 * MIN, { subject: "org:example/inst_1" }),
      grantEvent("granted", 0, { purpose: "example/unknown" }),
    ];
    const result = computeGrants(events, {
      revisions: { "example/newsletter": 1, "example/analytics": 2 },
    });
    expect(result.map((entry) => [entry.subject, entry.purpose, entry.grant.state])).toEqual([
      ["org:example/inst_1", "example/newsletter", "withdrawn"],
      ["person:example/8841", "example/analytics", "outdated"],
      ["person:example/8841", "example/newsletter", "granted"],
    ]);
  });

  test("passes the skew window on", () => {
    const events = [grantEvent("withdrawn", 0), grantEvent("granted", 4 * MIN)];
    const revisions = { "example/newsletter": 1 };
    expect(computeGrants(events, { revisions })[0]?.grant.state).toBe("withdrawn");
    expect(computeGrants(events, { revisions, skewWindowMs: 1000 })[0]?.grant.state).toBe(
      "granted",
    );
  });
});

describe("computeAcceptance (§8)", () => {
  function accepted(revision: number, at: string, id: Hash, document = "terms"): StoredEvent {
    return {
      id,
      v: 0,
      type: "accepted",
      subject: "org:example/inst_5512",
      actor: "person:example/8841",
      authority: ["terms.accept"],
      document,
      policy: h("e"),
      revision,
      occurredAt: at,
      origin: "app",
    };
  }
  const first = accepted(1, "2026-01-01T00:00:00.000Z", h("1"));
  const second = accepted(2, "2026-06-01T00:00:00.000Z", h("2"));

  test("none without an accepted event for the document", () => {
    expect(computeAcceptance([], { document: "terms", currentRevision: 1 })).toEqual({
      state: "none",
    });
    expect(
      computeAcceptance([first], { document: "processing_agreement", currentRevision: 1 }),
    ).toEqual({ state: "none" });
  });

  test("accepted at the current revision", () => {
    expect(computeAcceptance([first, second], { document: "terms", currentRevision: 2 })).toEqual({
      state: "accepted",
      revision: 2,
      event: h("2"),
    });
    expect(computeAcceptance([second, first], { document: "terms", currentRevision: 1 })).toEqual({
      state: "accepted",
      revision: 1,
      event: h("1"),
    });
  });

  test("outdated when only other revisions were accepted", () => {
    expect(computeAcceptance([first, second], { document: "terms", currentRevision: 3 })).toEqual({
      state: "outdated",
      revision: 2,
      event: h("2"),
    });
  });

  test("does not depend on order and can filter by subject", () => {
    const again = accepted(2, "2026-07-01T00:00:00.000Z", h("3"));
    const options = { document: "terms", currentRevision: 2 };
    expect(computeAcceptance([again, second, first], options)).toEqual(
      computeAcceptance([first, second, again], options),
    );
    expect(computeAcceptance([first], { ...options, subject: "org:example/other" })).toEqual({
      state: "none",
    });
  });
});
