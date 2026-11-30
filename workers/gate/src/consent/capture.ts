/**
 * What the consent page's script submits with a choice, and the proof of consent the middleware
 * makes of it (protocol §7, "Proof of consent"). The browser sends what it observed; encoding,
 * thinning, the summary and the proof of read are computed here, with the schema package.
 */
import {
  ConsentProofSchema,
  encodeTrace,
  endOfPolicyReached,
  KEY_CLASSES,
  MAX_TRACE_COORDINATE,
  MAX_TRACE_TIME_MS,
  PROOF_BUTTONS,
  PROTOCOL_VERSION,
  summarizeTrace,
  thinTrace,
  verifyProof,
  type ConsentProof,
  type ProofFailure,
  type ProofSurface,
  type TraceSample,
} from "@consentedge/schema";
import * as v from "valibot";

/** Most samples a submission may carry. The trace is thinned to the protocol's limits here. */
export const MAX_CAPTURE_SAMPLES = 20_000;
/** Longest body of a submission, in characters. */
export const MAX_SUBMISSION_LENGTH = 600_000;

const whole = (max: number) => v.pipe(v.number(), v.safeInteger(), v.minValue(0), v.maxValue(max));
const coordinate = whole(MAX_TRACE_COORDINATE);
const time = whole(MAX_TRACE_TIME_MS);
const size = v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(MAX_TRACE_COORDINATE));

/** One sample as the page sends it: `[kind, t, x, y]`, or `["k", t, class]` for a key press. */
const SampleSchema = v.union([
  v.strictTuple([v.picklist(["m", "d", "u", "a", "t", "e", "s"]), time, coordinate, coordinate]),
  v.strictTuple([v.literal("k"), time, v.picklist(KEY_CLASSES)]),
]);

/**
 * Valibot schema for the interaction a page recorded: the samples with their time since the
 * page was shown, the viewport, where the policy ends, and the button that was pressed.
 */
export const CaptureSchema = v.strictObject({
  samples: v.pipe(v.array(SampleSchema), v.maxLength(MAX_CAPTURE_SAMPLES)),
  /** Samples the page itself dropped to bound its memory. */
  dropped: whole(1_000_000_000),
  viewport: v.strictObject({ width: size, height: size }),
  policyEnd: v.nullable(size),
  button: v.strictObject({
    id: v.picklist(PROOF_BUTTONS),
    text: v.pipe(v.string(), v.maxLength(400)),
    rect: v.strictObject({ x: size, y: size, width: size, height: size }),
  }),
  activation: v.picklist(["pointer", "touch", "keyboard"]),
});
/** The interaction a page recorded. */
export type Capture = v.InferOutput<typeof CaptureSchema>;

/** A proof of consent, or why none could be made. */
export type ProofResult =
  | { ok: true; proof: ConsentProof }
  | { ok: false; failures: (ProofFailure | "out_of_order")[] };

/**
 * Makes the proof of consent from what a page recorded, and verifies it as core will
 * (`verifyProof`). The landing point and the time of the press are those of the last sample:
 * the page ends its recording with the release, touch end or key press that pressed the button.
 * `page` is the ID of the page token the submission carried (see page-token.ts).
 */
export function buildProof(capture: Capture, surface: ProofSurface, page: string): ProofResult {
  const all: TraceSample[] = capture.samples.map((sample) =>
    sample[0] === "k"
      ? { kind: "k", t: sample[1], key: sample[2] }
      : { kind: sample[0], t: sample[1], x: sample[2], y: sample[3] },
  );
  if (all.some((sample, index) => index > 0 && sample.t < (all[index - 1]?.t ?? 0))) {
    return { ok: false, failures: ["out_of_order"] };
  }
  let thinned: ReturnType<typeof thinTrace>;
  try {
    thinned = thinTrace(all);
  } catch {
    return { ok: false, failures: ["trace_malformed"] };
  }
  const { samples } = thinned;
  const summary = summarizeTrace(samples);
  const last = samples.at(-1);
  const proof = {
    v: PROTOCOL_VERSION,
    surface,
    trace: encodeTrace(samples),
    dropped: capture.dropped + thinned.dropped,
    summary,
    viewport: capture.viewport,
    policyEnd: capture.policyEnd,
    endReached:
      capture.policyEnd !== null &&
      endOfPolicyReached(capture.policyEnd, capture.viewport.height, summary.maxScrollY),
    button: {
      id: capture.button.id,
      // One line, as the button showed it.
      text: capture.button.text.replace(/\s+/g, " ").trim().slice(0, 80),
      rect: capture.button.rect,
    },
    activation: capture.activation,
    landing:
      capture.activation !== "keyboard" && last && last.kind !== "k"
        ? { x: last.x, y: last.y }
        : null,
    pressedAt: last?.t ?? 0,
    // The page token under which the middleware served the page.
    page,
  };
  const parsed = v.safeParse(ConsentProofSchema, proof);
  if (!parsed.success) return { ok: false, failures: ["malformed"] };
  const verified = verifyProof(parsed.output);
  return verified.ok ? { ok: true, proof: verified.proof } : verified;
}
