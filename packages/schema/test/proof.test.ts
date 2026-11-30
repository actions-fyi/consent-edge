import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  ConsentProofSchema,
  decodeTrace,
  encodeTrace,
  endOfPolicyReached,
  hashProof,
  landingWithinButton,
  MAX_TRACE_LENGTH,
  MAX_TRACE_SAMPLES,
  summarizeTrace,
  thinTrace,
  verifyConsentProof,
  verifyProof,
  type ConsentProof,
  type TraceSample,
} from "../src/index.ts";
import { exampleConsent, prng } from "./fixtures.ts";

const SAMPLES: TraceSample[] = [
  { kind: "s", t: 400, x: 0, y: 600 },
  { kind: "m", t: 650, x: 300, y: 880 },
  { kind: "m", t: 666, x: 310, y: 900 },
  { kind: "d", t: 786, x: 312, y: 905 },
  { kind: "u", t: 871, x: 312, y: 905 },
];
const TRACE = "s400,0,600;m250,300,880;m16,310,900;d120,312,905;u85,312,905";

/** The proof example of protocol §7. */
function exampleProof(change: (proof: ConsentProof) => void = () => {}): ConsentProof {
  const proof: ConsentProof = {
    v: 0,
    surface: "consent_page",
    trace: TRACE,
    dropped: 0,
    summary: summarizeTrace(SAMPLES),
    viewport: { width: 1280, height: 720 },
    policyEnd: 1200,
    endReached: true,
    button: {
      id: "allow_selected",
      text: "Allow selected",
      rect: { x: 280, y: 890, width: 160, height: 40 },
    },
    activation: "pointer",
    landing: { x: 312, y: 905 },
    pressedAt: 871,
    page: "0123456789abcdef0123456789abcdef",
  };
  change(proof);
  return proof;
}

function retrace(proof: ConsentProof, samples: TraceSample[]): void {
  proof.trace = encodeTrace(samples);
  proof.summary = summarizeTrace(samples);
  proof.pressedAt = samples.at(-1)?.t ?? 0;
}

function failures(proof: unknown): string[] {
  const result = verifyProof(proof);
  return result.ok ? [] : result.failures;
}

describe("the trace (§7)", () => {
  test("is encoded compactly, with times relative to the sample before", () => {
    expect(encodeTrace(SAMPLES)).toBe(TRACE);
    expect(decodeTrace(TRACE)).toEqual(SAMPLES);
    expect(encodeTrace([])).toBe("");
    expect(decodeTrace("")).toEqual([]);
  });

  test("a key press records its class, never the key", () => {
    const keys: TraceSample[] = [
      { kind: "k", t: 10, key: "t" },
      { kind: "k", t: 10, key: "e" },
    ];
    expect(encodeTrace(keys)).toBe("k10,t;k0,e");
    expect(decodeTrace("k10,t;k0,e")).toEqual(keys);
    expect(decodeTrace("k10,x")).toBeUndefined();
    expect(decodeTrace("k10,Enter")).toBeUndefined();
  });

  test("round trip of every kind", () => {
    const random = prng(7);
    const kinds = ["m", "d", "u", "a", "t", "e", "s"] as const;
    let time = 0;
    const samples: TraceSample[] = Array.from({ length: 500 }, (_unused, index) => {
      time += Math.floor(random() * 40);
      return index % 50 === 49
        ? { kind: "k", t: time, key: "a" }
        : {
            kind: kinds[index % kinds.length] ?? "m",
            t: time,
            x: Math.floor(random() * 2000),
            y: Math.floor(random() * 9000),
          };
    });
    expect(decodeTrace(encodeTrace(samples))).toEqual(samples);
  });

  test.each([
    "m1,2",
    "m1,2,3,4",
    "x1,2,3",
    "m01,2,3",
    "m1,2,3;",
    ";m1,2,3",
    "m-1,2,3",
    "m1.5,2,3",
    "m1,2,3 ",
    "M1,2,3",
    "m1,2000000,3",
    "m90000000,1,1",
    "m1,2,3\nm1,2,3",
  ])("a malformed trace (%j) does not decode", (trace) => {
    expect(decodeTrace(trace)).toBeUndefined();
  });

  test("the encoder refuses what the decoder would", () => {
    expect(() =>
      encodeTrace([
        { kind: "m", t: 5, x: 1, y: 1 },
        { kind: "m", t: 4, x: 1, y: 1 },
      ]),
    ).toThrow(RangeError);
    expect(() => encodeTrace([{ kind: "m", t: 1.5, x: 1, y: 1 }])).toThrow(RangeError);
    expect(() => encodeTrace([{ kind: "m", t: 1, x: -1, y: 1 }])).toThrow(RangeError);
    expect(() => encodeTrace([{ kind: "m", t: 86_400_001, x: 1, y: 1 }])).toThrow(RangeError);
    const many = Array.from({ length: MAX_TRACE_SAMPLES + 1 }, (_unused, index): TraceSample => ({
      kind: "m",
      t: index,
      x: 1,
      y: 1,
    }));
    expect(() => encodeTrace(many)).toThrow(RangeError);
  });

  test("has a size limit, and a long trace is thinned to fit", () => {
    expect(MAX_TRACE_LENGTH).toBe(32_768);
    const long: TraceSample[] = [
      ...Array.from({ length: 20_000 }, (_unused, index): TraceSample => ({
        kind: "m",
        t: index * 16,
        x: 1000 + (index % 500),
        y: 2000 + (index % 700),
      })),
      { kind: "d", t: 320_000, x: 5, y: 5 },
      { kind: "u", t: 320_050, x: 5, y: 5 },
    ];
    expect(() => encodeTrace(long)).toThrow(RangeError);
    const thinned = thinTrace(long);
    const encoded = encodeTrace(thinned.samples);
    expect(encoded.length).toBeLessThanOrEqual(MAX_TRACE_LENGTH);
    expect(thinned.samples.length).toBeLessThanOrEqual(MAX_TRACE_SAMPLES);
    expect(thinned.dropped).toBe(long.length - thinned.samples.length);
    expect(thinned.samples[0]).toEqual(long[0]);
    expect(thinned.samples.slice(-3)).toEqual(long.slice(-3));
    expect(thinTrace(SAMPLES)).toEqual({ samples: SAMPLES, dropped: 0 });
  });

  test("presses and key presses are never dropped", () => {
    const presses = Array.from({ length: 50 }, (_unused, index): TraceSample => ({
      kind: "d",
      t: index,
      x: 1,
      y: 1,
    }));
    expect(() => thinTrace(presses, { maxSamples: 10 })).toThrow(RangeError);
    const mixed: TraceSample[] = [
      { kind: "k", t: 1, key: "t" },
      ...Array.from({ length: 9 }, (_unused, index): TraceSample => ({
        kind: "s",
        t: 2 + index,
        x: 0,
        y: index,
      })),
      { kind: "k", t: 20, key: "e" },
    ];
    const thinned = thinTrace(mixed, { maxSamples: 6 });
    expect(thinned.samples.filter((sample) => sample.kind === "k")).toHaveLength(2);
    expect(thinned.samples.at(-2)).toEqual({ kind: "s", t: 10, x: 0, y: 8 });
  });

  test("the summary: duration, gaps, input kinds, how far the page was scrolled", () => {
    expect(summarizeTrace(SAMPLES)).toEqual({
      durationMs: 871,
      samples: 5,
      pointerMoves: 2,
      touchMoves: 0,
      scrolls: 1,
      keys: 0,
      longestGapMs: 400,
      maxScrollY: 600,
      inputs: ["pointer"],
    });
    expect(
      summarizeTrace([
        { kind: "a", t: 5, x: 1, y: 1 },
        { kind: "t", t: 6, x: 1, y: 2 },
        { kind: "e", t: 7, x: 1, y: 2 },
        { kind: "k", t: 900, key: "s" },
      ]),
    ).toMatchObject({ touchMoves: 1, keys: 1, longestGapMs: 893, inputs: ["keyboard", "touch"] });
    expect(summarizeTrace([])).toMatchObject({ durationMs: 0, samples: 0, inputs: [] });
  });
});

describe("the proof of consent (§7)", () => {
  test("the example verifies, and has a fixed hash", async () => {
    expect(verifyProof(exampleProof())).toEqual({ ok: true, proof: exampleProof() });
    expect(await hashProof(exampleProof())).toBe(
      "sha256:39b551eb84b8db27a0651fdee093f95faff21f4f4d0e9faf89aa3f123f3a04b5",
    );
  });

  test("it names no IP address, no user agent and no free text beside the button's own", () => {
    for (const extra of [{ ip: "203.0.113.7" }, { userAgent: "Mozilla/5.0" }, { language: "de" }]) {
      expect(v.is(ConsentProofSchema, { ...exampleProof(), ...extra })).toBe(false);
    }
    expect(failures({ ...exampleProof(), note: "x" })).toEqual(["malformed"]);
    expect(failures(exampleProof((proof) => (proof.button.text = "a\nb")))).toEqual(["malformed"]);
    expect(failures(exampleProof((proof) => (proof.button.text = "x".repeat(81))))).toEqual([
      "malformed",
    ]);
    expect(
      failures(exampleProof((proof) => (proof.trace = "x".repeat(MAX_TRACE_LENGTH + 1)))),
    ).toEqual(["malformed"]);
  });

  test("the landing point lies within the button's boundaries, edges included", () => {
    const rect = { x: 280, y: 890, width: 160, height: 40 };
    expect(landingWithinButton(rect, { x: 312, y: 905 })).toBe(true);
    expect(landingWithinButton(rect, { x: 280, y: 890 })).toBe(true);
    expect(landingWithinButton(rect, { x: 440, y: 930 })).toBe(true);
    expect(landingWithinButton(rect, { x: 279.9, y: 905 })).toBe(false);
    expect(landingWithinButton(rect, { x: 440.1, y: 905 })).toBe(false);
    expect(landingWithinButton(rect, { x: 312, y: 889 })).toBe(false);
    expect(landingWithinButton(rect, { x: 312, y: 931 })).toBe(false);
  });

  test.each<[string, (proof: ConsentProof) => void, string[]]>([
    [
      "a landing point outside the button",
      (proof) => {
        retrace(proof, [...SAMPLES.slice(0, 4), { kind: "u", t: 871, x: 500, y: 905 }]);
        proof.landing = { x: 500, y: 905 };
      },
      ["landing_outside_button"],
    ],
    [
      "a press that began outside the button",
      (proof) => {
        retrace(proof, [
          ...SAMPLES.slice(0, 3),
          { kind: "d", t: 786, x: 100, y: 100 },
          SAMPLES[4] as TraceSample,
        ]);
      },
      ["press_outside_button"],
    ],
    [
      "a landing point that is not the last sample",
      (proof) => {
        proof.landing = { x: 313, y: 905 };
      },
      ["landing_mismatch"],
    ],
    [
      "a click without a landing point",
      (proof) => {
        proof.landing = null;
      },
      ["landing_mismatch"],
    ],
    [
      "a trace that does not end with the press",
      (proof) => {
        retrace(proof, SAMPLES.slice(0, 4));
      },
      ["press_not_in_trace"],
    ],
    [
      "a press time that is not the last sample's",
      (proof) => {
        proof.pressedAt = 900;
      },
      ["press_time_mismatch"],
    ],
    [
      "a summary of another trace",
      (proof) => {
        proof.summary = { ...proof.summary, pointerMoves: 200 };
      },
      ["summary_mismatch"],
    ],
    [
      "a trace that does not decode",
      (proof) => {
        proof.trace = "m1,2";
      },
      ["trace_malformed"],
    ],
    [
      "an end of the policy that was not reached",
      (proof) => {
        proof.policyEnd = 1400;
      },
      ["end_reached_mismatch"],
    ],
    [
      "an end that was reached but is denied",
      (proof) => {
        proof.endReached = false;
      },
      ["end_reached_mismatch"],
    ],
    [
      "a touch claimed for a pointer trace",
      (proof) => {
        proof.activation = "touch";
      },
      ["press_not_in_trace", "press_outside_button"],
    ],
  ])("refuses %s", (_name, change, expected) => {
    expect(failures(exampleProof(change))).toEqual(expected);
  });

  test("proof of read: the end of the policy was scrolled into view", () => {
    expect(endOfPolicyReached(1200, 720, 600)).toBe(true);
    expect(endOfPolicyReached(1200, 720, 480)).toBe(true);
    expect(endOfPolicyReached(1200, 720, 479)).toBe(false);
    expect(endOfPolicyReached(500, 720, 0)).toBe(true);
    const short = exampleProof((proof) => {
      retrace(proof, SAMPLES.slice(1));
      proof.policyEnd = 700;
    });
    expect(verifyProof(short).ok).toBe(true);
    const unread = exampleProof((proof) => {
      retrace(proof, SAMPLES.slice(1));
      proof.endReached = false;
    });
    expect(verifyProof(unread).ok).toBe(true);
  });

  test("a touch", () => {
    const touch = exampleProof((proof) => {
      retrace(proof, [
        { kind: "s", t: 300, x: 0, y: 700 },
        { kind: "a", t: 900, x: 300, y: 900 },
        { kind: "e", t: 960, x: 301, y: 902 },
      ]);
      proof.activation = "touch";
      proof.landing = { x: 301, y: 902 };
    });
    expect(verifyProof(touch).ok).toBe(true);
  });

  test("a consent with very little interaction is valid: one key press", () => {
    const keyboard = exampleProof((proof) => {
      retrace(proof, [{ kind: "k", t: 4200, key: "e" }]);
      proof.activation = "keyboard";
      proof.landing = null;
      proof.policyEnd = 600;
    });
    expect(verifyProof(keyboard).ok).toBe(true);
    expect(failures({ ...keyboard, landing: { x: 1, y: 1 } })).toEqual(["landing_mismatch"]);
    const tab = exampleProof((proof) => {
      retrace(proof, [{ kind: "k", t: 4200, key: "t" }]);
      proof.activation = "keyboard";
      proof.landing = null;
      proof.policyEnd = 600;
    });
    expect(failures(tab)).toEqual(["press_not_in_trace"]);
  });

  test("the merge prompt and the portal show no policy", () => {
    const portal = exampleProof((proof) => {
      proof.surface = "portal";
      delete proof.page;
      proof.policyEnd = null;
      proof.endReached = false;
      proof.button = { ...proof.button, id: "confirm", text: "Confirm" };
    });
    expect(verifyProof(portal).ok).toBe(true);
    // A page of the middleware names the page token it was served with; the portal has none.
    expect(failures({ ...portal, page: "0123456789abcdef0123456789abcdef" })).toEqual([
      "page_mismatch",
    ]);
    const { page: _page, ...unserved } = exampleProof();
    expect(failures(unserved)).toEqual(["page_mismatch"]);
    expect(failures({ ...unserved, page: "short" })).toEqual(["malformed"]);
    expect(failures({ ...portal, endReached: true })).toEqual(["end_reached_mismatch"]);
  });
});

describe("a proof against its consent record (§7)", () => {
  test("the record names the proof by its hash, and the choices fit the button", async () => {
    const proof = exampleProof();
    const consent = { ...exampleConsent(), proof: await hashProof(proof) };
    expect(await verifyConsentProof(consent, proof)).toEqual({ ok: true, proof });
    expect(await verifyConsentProof(exampleConsent(), proof)).toEqual({
      ok: false,
      failures: ["hash_mismatch"],
    });
    expect(await verifyConsentProof(consent, { ...proof, pressedAt: 1 })).toEqual({
      ok: false,
      failures: ["press_time_mismatch"],
    });
  });

  test.each<["allow_all" | "only_required" | "allow_selected", string[], boolean]>([
    ["allow_all", ["newsletter", "performance-tracking"], true],
    ["allow_all", ["newsletter"], false],
    ["only_required", [], true],
    ["only_required", ["newsletter"], false],
    ["allow_selected", [], true],
    ["allow_selected", ["newsletter"], true],
    ["allow_selected", ["newsletter", "performance-tracking"], true],
  ])("%s with %j: %s", async (button, granted, ok) => {
    const proof = exampleProof((draft) => (draft.button.id = button));
    const consent = { ...exampleConsent(), granted, proof: await hashProof(proof) };
    const result = await verifyConsentProof(consent, proof);
    expect(result.ok).toBe(ok);
    if (!result.ok) expect(result.failures).toEqual(["button_mismatch"]);
  });
});
