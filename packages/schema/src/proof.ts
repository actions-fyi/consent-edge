/**
 * Proof of consent: the interaction on the consent page, kept beside the consent record
 * (protocol §7, "Proof of consent").
 */
import * as v from "valibot";
import type { ConsentEvent, ConsentEventInput } from "./events.ts";
import { hashCanonical, type Hash } from "./hash.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Longest encoded trace, in characters. */
export const MAX_TRACE_LENGTH = 32_768;
/** Most samples in a trace. */
export const MAX_TRACE_SAMPLES = 4096;
/** Latest time of a sample: 24 hours after the page was shown. */
export const MAX_TRACE_TIME_MS = 86_400_000;
/** Largest coordinate of a sample. */
export const MAX_TRACE_COORDINATE = 1_000_000;

/**
 * The kinds of samples, by their letter in the encoded trace:
 * `m` pointer move, `d` pointer down, `u` pointer up, `a` touch start, `t` touch move,
 * `e` touch end, `s` scroll, `k` key press.
 */
export const TRACE_KINDS = ["m", "d", "u", "a", "t", "e", "s", "k"] as const;
/** One of {@link TRACE_KINDS}. */
export type TraceKind = (typeof TRACE_KINDS)[number];

/**
 * The classes of keys, by their letter in the encoded trace. Which key was pressed is not
 * recorded, only its class: `t` Tab, `e` Enter, `s` Space, `a` an arrow key, `p` Page Up, Page
 * Down, Home or End, `o` any other key.
 */
export const KEY_CLASSES = ["t", "e", "s", "a", "p", "o"] as const;
/** One of {@link KEY_CLASSES}. */
export type KeyClass = (typeof KEY_CLASSES)[number];

/** One sample of the interaction. */
export type TraceSample =
  | {
      kind: Exclude<TraceKind, "k">;
      /** Milliseconds since the page was shown. */
      t: number;
      /**
       * For pointer and touch samples: the point in page coordinates (CSS pixels from the top
       * left of the document). For `s`: the scroll offsets of the page.
       */
      x: number;
      y: number;
    }
  | { kind: "k"; t: number; key: KeyClass };

function isCount(value: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/**
 * Encodes a trace (protocol §7). The samples are joined by `;`. Each is the letter of its kind,
 * the milliseconds since the previous sample (since the page was shown, for the first) and, after
 * commas, `x` and `y`, or for a key press the letter of its class: `m12,340,560;k35,t;u8,400,912`.
 * Numbers are non-negative decimal integers without leading zeros.
 *
 * Throws a `RangeError` if a sample is out of range or the samples are not in time order, and if
 * the trace has more than {@link MAX_TRACE_SAMPLES} samples or {@link MAX_TRACE_LENGTH}
 * characters ({@link thinTrace} makes a trace fit).
 */
export function encodeTrace(samples: readonly TraceSample[]): string {
  if (samples.length > MAX_TRACE_SAMPLES) throw new RangeError("Too many samples");
  let previous = 0;
  const parts = samples.map((sample) => {
    if (!isCount(sample.t, MAX_TRACE_TIME_MS) || sample.t < previous) {
      throw new RangeError("Sample times must be whole milliseconds in ascending order");
    }
    const delta = sample.t - previous;
    previous = sample.t;
    if (sample.kind === "k") {
      if (!KEY_CLASSES.includes(sample.key)) throw new RangeError("Unknown key class");
      return `k${delta},${sample.key}`;
    }
    if (!TRACE_KINDS.includes(sample.kind)) throw new RangeError("Unknown sample kind");
    if (!isCount(sample.x, MAX_TRACE_COORDINATE) || !isCount(sample.y, MAX_TRACE_COORDINATE)) {
      throw new RangeError("Coordinates must be whole numbers from 0");
    }
    return `${sample.kind}${delta},${sample.x},${sample.y}`;
  });
  const encoded = parts.join(";");
  if (encoded.length > MAX_TRACE_LENGTH) throw new RangeError("The trace is too long");
  return encoded;
}

const NUMBER = "(0|[1-9][0-9]{0,8})";
const POINT_SAMPLE = new RegExp(`^([mduates])${NUMBER},${NUMBER},${NUMBER}$`);
const KEY_SAMPLE = new RegExp(`^k${NUMBER},([tesapo])$`);

/**
 * Decodes a trace (protocol §7). Returns `undefined` if it is not exactly what
 * {@link encodeTrace} writes within the limits. The empty string is the empty trace.
 */
export function decodeTrace(encoded: string): TraceSample[] | undefined {
  if (encoded.length > MAX_TRACE_LENGTH) return undefined;
  if (encoded === "") return [];
  const parts = encoded.split(";");
  if (parts.length > MAX_TRACE_SAMPLES) return undefined;
  const samples: TraceSample[] = [];
  let time = 0;
  for (const part of parts) {
    const key = KEY_SAMPLE.exec(part);
    const point = key ? null : POINT_SAMPLE.exec(part);
    if (key) {
      time += Number(key[1]);
      samples.push({ kind: "k", t: time, key: key[2] as KeyClass });
    } else if (point) {
      time += Number(point[2]);
      const [x, y] = [Number(point[3]), Number(point[4])];
      if (x > MAX_TRACE_COORDINATE || y > MAX_TRACE_COORDINATE) return undefined;
      samples.push({ kind: point[1] as Exclude<TraceKind, "k">, t: time, x, y });
    } else {
      return undefined;
    }
    if (time > MAX_TRACE_TIME_MS) return undefined;
  }
  return samples;
}

const MOVES: ReadonlySet<TraceKind> = new Set(["m", "t", "s"]);

/**
 * Makes a trace fit the limits (protocol §7): while it has too many samples or encodes too long,
 * every second sample of each run of pointer moves, touch moves or scrolls is dropped, the first
 * and the last of a run being kept. Presses, releases and key presses are never dropped. Returns
 * the samples kept and how many were dropped. Throws a `RangeError` if the trace still does not
 * fit when nothing more can be dropped.
 */
export function thinTrace(
  samples: readonly TraceSample[],
  limits: { maxLength?: number; maxSamples?: number } = {},
): { samples: TraceSample[]; dropped: number } {
  const maxLength = Math.min(limits.maxLength ?? MAX_TRACE_LENGTH, MAX_TRACE_LENGTH);
  const maxSamples = Math.min(limits.maxSamples ?? MAX_TRACE_SAMPLES, MAX_TRACE_SAMPLES);
  let kept = [...samples];
  const fits = (): boolean => {
    if (kept.length > maxSamples) return false;
    let length = Math.max(kept.length - 1, 0);
    let previous = 0;
    for (const sample of kept) {
      const delta = sample.t - previous;
      previous = sample.t;
      length +=
        sample.kind === "k"
          ? 3 + String(delta).length
          : 3 + String(delta).length + String(sample.x).length + String(sample.y).length;
    }
    return length <= maxLength;
  };
  while (!fits()) {
    const next: TraceSample[] = [];
    let run = 0;
    for (const [index, sample] of kept.entries()) {
      const inRun = MOVES.has(sample.kind);
      const sameAsNext = inRun && kept[index + 1]?.kind === sample.kind;
      run = inRun && kept[index - 1]?.kind === sample.kind ? run + 1 : 0;
      if (inRun && sameAsNext && run % 2 === 1) continue;
      next.push(sample);
    }
    if (next.length === kept.length) throw new RangeError("The trace cannot be made to fit");
    kept = next;
  }
  return { samples: kept, dropped: samples.length - kept.length };
}

/** The kinds of input a trace shows. */
export const INPUT_KINDS = ["keyboard", "pointer", "touch"] as const;
/** One of {@link INPUT_KINDS}. */
export type InputKind = (typeof INPUT_KINDS)[number];

const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0));

/** Valibot schema for the summary of a trace. */
export const TraceSummarySchema = v.strictObject({
  /** Milliseconds from the page being shown to the last sample. */
  durationMs: count,
  /** The number of samples. */
  samples: count,
  pointerMoves: count,
  touchMoves: count,
  scrolls: count,
  keys: count,
  /** The longest time without a sample, in milliseconds, the time before the first included. */
  longestGapMs: count,
  /** The largest vertical scroll offset of a scroll sample. */
  maxScrollY: count,
  /** The kinds of input seen, sorted. */
  inputs: v.array(v.picklist(INPUT_KINDS)),
});
/** The summary of a trace. */
export type TraceSummary = v.InferOutput<typeof TraceSummarySchema>;

/** Computes the summary of a trace (protocol §7). */
export function summarizeTrace(samples: readonly TraceSample[]): TraceSummary {
  const inputs = new Set<InputKind>();
  const summary: TraceSummary = {
    durationMs: samples.at(-1)?.t ?? 0,
    samples: samples.length,
    pointerMoves: 0,
    touchMoves: 0,
    scrolls: 0,
    keys: 0,
    longestGapMs: 0,
    maxScrollY: 0,
    inputs: [],
  };
  let previous = 0;
  for (const sample of samples) {
    summary.longestGapMs = Math.max(summary.longestGapMs, sample.t - previous);
    previous = sample.t;
    if (sample.kind === "k") {
      summary.keys += 1;
      inputs.add("keyboard");
    } else if (sample.kind === "s") {
      summary.scrolls += 1;
      summary.maxScrollY = Math.max(summary.maxScrollY, sample.y);
    } else if (sample.kind === "m" || sample.kind === "d" || sample.kind === "u") {
      if (sample.kind === "m") summary.pointerMoves += 1;
      inputs.add("pointer");
    } else {
      if (sample.kind === "t") summary.touchMoves += 1;
      inputs.add("touch");
    }
  }
  summary.inputs = [...inputs].toSorted();
  return summary;
}

/** The buttons a proof can name: the three of the consent page, and `confirm`. */
export const PROOF_BUTTONS = ["allow_all", "only_required", "allow_selected", "confirm"] as const;
/** One of {@link PROOF_BUTTONS}. */
export type ProofButton = (typeof PROOF_BUTTONS)[number];

/** Where a consent was given. */
export const PROOF_SURFACES = ["consent_page", "merge_prompt", "portal"] as const;
/** One of {@link PROOF_SURFACES}. */
export type ProofSurface = (typeof PROOF_SURFACES)[number];

/** How the button was pressed. */
export const ACTIVATIONS = ["pointer", "touch", "keyboard"] as const;
/** One of {@link ACTIVATIONS}. */
export type Activation = (typeof ACTIVATIONS)[number];

const length = v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(MAX_TRACE_COORDINATE));

/** Valibot schema for a rectangle in page coordinates (CSS pixels). */
export const RectSchema = v.strictObject({ x: length, y: length, width: length, height: length });
/** A rectangle in page coordinates. */
export type Rect = v.InferOutput<typeof RectSchema>;

/** Valibot schema for a point in page coordinates. */
export const PointSchema = v.strictObject({ x: length, y: length });
/** A point in page coordinates. */
export type Point = v.InferOutput<typeof PointSchema>;

/**
 * Valibot schema for a proof of consent (protocol §7): what the page that asked recorded of the
 * act of consenting. It names no IP address, no user agent, and not which keys were pressed. The
 * only text is the button's own.
 */
export const ConsentProofSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  /** The page that asked. */
  surface: v.picklist(PROOF_SURFACES),
  /** The interaction, encoded ({@link encodeTrace}). */
  trace: v.pipe(v.string(), v.maxLength(MAX_TRACE_LENGTH)),
  /** How many samples were dropped to make the trace fit ({@link thinTrace}). */
  dropped: count,
  /** {@link summarizeTrace} of the trace. */
  summary: TraceSummarySchema,
  /** The size of the browser's viewport, in CSS pixels. */
  viewport: v.strictObject({ width: length, height: length }),
  /**
   * The vertical page coordinate at which the policy ends and the buttons begin; `null` on a
   * page that shows no policy.
   */
  policyEnd: v.nullable(length),
  /** Proof of read: the end of the policy was scrolled into view. */
  endReached: v.boolean(),
  /** The button that was pressed: which, its text as shown, its place and size in the page. */
  button: v.strictObject({
    id: v.picklist(PROOF_BUTTONS),
    text: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(80),
      // oxlint-disable-next-line no-control-regex
      v.regex(/^[^\u0000-\u001F\u007F]*$/, "Expected one line of text"),
    ),
    rect: RectSchema,
  }),
  activation: v.picklist(ACTIVATIONS),
  /** Where the click or touch landed, in page coordinates; `null` for the keyboard. */
  landing: v.nullable(PointSchema),
  /** When the button was pressed, in milliseconds since the page was shown. */
  pressedAt: count,
  /**
   * The ID (`jti`) of the page token under which the middleware served the page (protocol §12).
   * It ties the act to one page the middleware served, and the receipt covers it. A page of the
   * privacy portal has none.
   */
  page: v.exactOptional(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{16,64}$/))),
});
/** A proof of consent. */
export type ConsentProof = v.InferOutput<typeof ConsentProofSchema>;

/** The hash of a proof of consent: of its canonical form. A consent record names it. */
export async function hashProof(proof: ConsentProof): Promise<Hash> {
  return hashCanonical(proof);
}

/**
 * True when a point lies within a rectangle, its edges included (protocol §7). This is the
 * reproducible part of the proof: the click or touch landed on the button.
 */
export function landingWithinButton(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

/**
 * True when a page scrolled to `maxScrollY` with a viewport of `viewportHeight` has shown the
 * vertical coordinate `policyEnd` (protocol §7, proof of read).
 */
export function endOfPolicyReached(
  policyEnd: number,
  viewportHeight: number,
  maxScrollY: number,
): boolean {
  return maxScrollY + viewportHeight >= policyEnd;
}

/** What {@link verifyProof} can find wrong. */
export const PROOF_FAILURES = [
  /** The proof does not have the shape of protocol §7. */
  "malformed",
  /** The trace does not decode. */
  "trace_malformed",
  /** `summary` is not the summary of the trace. */
  "summary_mismatch",
  /** `pressedAt` is not the time of the last sample. */
  "press_time_mismatch",
  /** The last sample is not the press that `activation` names. */
  "press_not_in_trace",
  /** A click or touch without a landing point, or a key press with one. */
  "landing_mismatch",
  /** The landing point is not within the button's boundaries. */
  "landing_outside_button",
  /** The press that began the click or touch was not within the button's boundaries. */
  "press_outside_button",
  /** `endReached` does not follow from the trace, the viewport and `policyEnd`. */
  "end_reached_mismatch",
  /** A page of the middleware without the ID of its page token, or a portal page with one. */
  "page_mismatch",
] as const;
/** One of {@link PROOF_FAILURES}. */
export type ProofFailure = (typeof PROOF_FAILURES)[number];

/** The result of {@link verifyProof}. */
export type ProofVerification =
  | { ok: true; proof: ConsentProof }
  | { ok: false; failures: ProofFailure[] };

/**
 * Verifies a proof of consent on its own (protocol §7). Pure and reproducible:
 *
 * 1. The proof has the shape of the schema and its trace decodes.
 * 2. `summary` equals {@link summarizeTrace} of the trace.
 * 3. The last sample is the press, at `pressedAt`: a pointer up (`u`) for `pointer`, a touch end
 *    (`e`) for `touch`, an Enter or Space key press for `keyboard`.
 * 4. For `pointer` and `touch`: `landing` is the point of that last sample and lies within the
 *    button's boundaries ({@link landingWithinButton}), and so does the pointer down or touch
 *    start before it. For `keyboard` `landing` is `null`.
 * 5. `endReached` is true exactly when `policyEnd` is not `null` and
 *    {@link endOfPolicyReached} holds for the viewport's height and the summary's `maxScrollY`.
 * 6. A page of the middleware (`consent_page`, `merge_prompt`) names its page token in `page`;
 *    a page of the portal names none.
 *
 * A proof with very little interaction is valid: a keyboard or screen reader user may produce a
 * single key press.
 */
export function verifyProof(input: unknown): ProofVerification {
  const parsed = v.safeParse(ConsentProofSchema, input);
  if (!parsed.success) return { ok: false, failures: ["malformed"] };
  const proof = parsed.output;
  const samples = decodeTrace(proof.trace);
  if (!samples) return { ok: false, failures: ["trace_malformed"] };
  const failures: ProofFailure[] = [];

  const summary = summarizeTrace(samples);
  const same = (Object.keys(summary) as (keyof TraceSummary)[]).every((key) =>
    key === "inputs"
      ? summary.inputs.join() === proof.summary.inputs.join()
      : summary[key] === proof.summary[key],
  );
  if (!same) failures.push("summary_mismatch");

  if ((proof.surface === "portal") !== (proof.page === undefined)) failures.push("page_mismatch");

  const last = samples.at(-1);
  if (last?.t !== proof.pressedAt) failures.push("press_time_mismatch");
  if (proof.activation === "keyboard") {
    if (last?.kind !== "k" || (last.key !== "e" && last.key !== "s")) {
      failures.push("press_not_in_trace");
    }
    if (proof.landing !== null) failures.push("landing_mismatch");
  } else {
    const [down, up] =
      proof.activation === "pointer" ? (["d", "u"] as const) : (["a", "e"] as const);
    if (last?.kind !== up) failures.push("press_not_in_trace");
    if (proof.landing === null) {
      failures.push("landing_mismatch");
    } else {
      if (last?.kind === up && (last.x !== proof.landing.x || last.y !== proof.landing.y)) {
        failures.push("landing_mismatch");
      }
      if (!landingWithinButton(proof.button.rect, proof.landing)) {
        failures.push("landing_outside_button");
      }
    }
    const began = samples.findLast((sample) => sample.kind === down);
    if (!began || began.kind === "k" || !landingWithinButton(proof.button.rect, began)) {
      failures.push("press_outside_button");
    }
  }

  const reached =
    proof.policyEnd !== null &&
    endOfPolicyReached(proof.policyEnd, proof.viewport.height, summary.maxScrollY);
  if (reached !== proof.endReached) failures.push("end_reached_mismatch");

  return failures.length === 0 ? { ok: true, proof } : { ok: false, failures };
}

/** What {@link verifyConsentProof} can find wrong, beside the {@link PROOF_FAILURES}. */
export const CONSENT_PROOF_FAILURES = [
  /** The consent record names another proof. */
  "hash_mismatch",
  /** The record's choices are not what the pressed button means. */
  "button_mismatch",
] as const;

/**
 * Verifies a proof against the consent record that names it (protocol §7): the proof verifies on
 * its own ({@link verifyProof}), its hash is the record's `proof`, and the choices fit the
 * button: `allow_all` grants everything offered, `only_required` grants nothing.
 */
export async function verifyConsentProof(
  event: Pick<ConsentEvent | ConsentEventInput, "offered" | "granted" | "proof">,
  proof: unknown,
): Promise<
  | { ok: true; proof: ConsentProof }
  | { ok: false; failures: (ProofFailure | (typeof CONSENT_PROOF_FAILURES)[number])[] }
> {
  const verified = verifyProof(proof);
  if (!verified.ok) return verified;
  const failures: (typeof CONSENT_PROOF_FAILURES)[number][] = [];
  if ((await hashProof(verified.proof)) !== event.proof) failures.push("hash_mismatch");
  const offered = Object.keys(event.offered).length;
  const { id } = verified.proof.button;
  if (
    (id === "allow_all" && event.granted.length !== offered) ||
    (id === "only_required" && event.granted.length !== 0)
  ) {
    failures.push("button_mismatch");
  }
  return failures.length === 0 ? verified : { ok: false, failures };
}
