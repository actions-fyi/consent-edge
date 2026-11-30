/**
 * Records the interaction on a page that asks for consent and makes the proof of consent from
 * it (protocol §7, "Proof of consent"). Everything about the format (samples, encoding,
 * thinning, summary, proof of read) is the schema package's; this module only collects.
 *
 * Nothing is sent anywhere while it records. The samples stay in memory until a button is
 * pressed and are dropped when the page is left.
 */
import {
  encodeTrace,
  endOfPolicyReached,
  MAX_TRACE_COORDINATE,
  MAX_TRACE_TIME_MS,
  summarizeTrace,
  thinTrace,
} from "@consentedge/schema";
import type {
  Activation,
  ConsentProof,
  KeyClass,
  ProofButton,
  ProofSurface,
  Rect,
  TraceSample,
} from "@consentedge/schema";

/** A move or scroll closer than this to the one before it is not recorded, in milliseconds. */
export const MOVE_INTERVAL_MS = 24;

/** Above this many samples in memory, runs of moves are thinned to half as many. */
export const MEMORY_SAMPLES = 16_384;

/** The class of a key (`KeyboardEvent.key`). Which key was pressed is never kept. */
export function keyClass(key: string): KeyClass {
  if (key === "Tab") return "t";
  if (key === "Enter") return "e";
  if (key === " " || key === "Spacebar") return "s";
  if (key.startsWith("Arrow")) return "a";
  if (key === "PageUp" || key === "PageDown" || key === "Home" || key === "End") return "p";
  return "o";
}

function coordinate(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_TRACE_COORDINATE, Math.round(value)));
}

/**
 * The boundaries of an element in page coordinates, as whole CSS pixels that contain it: a
 * point rounded to whole pixels that lay within the element lies within the rectangle.
 */
export function pageRect(
  box: { left: number; top: number; right: number; bottom: number },
  scroll: { x: number; y: number },
): Rect {
  const x = coordinate(Math.floor(box.left + scroll.x));
  const y = coordinate(Math.floor(box.top + scroll.y));
  return {
    x,
    y,
    width: Math.max(0, coordinate(Math.ceil(box.right + scroll.x)) - x),
    height: Math.max(0, coordinate(Math.ceil(box.bottom + scroll.y)) - y),
  };
}

/** One line of at most 80 characters: the form a proof keeps a button's text in. */
export function buttonText(text: string): string {
  const line = text
    .replaceAll(/\p{Cc}+/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** Collects the samples of one showing of a page. */
export interface Recorder {
  /** A pointer of a mouse or pen moved, went down or up, at a point in page coordinates. */
  pointer(kind: "m" | "d" | "u", x: number, y: number): void;
  /** A touch started, moved or ended, at a point in page coordinates. */
  touch(kind: "a" | "t" | "e", x: number, y: number): void;
  /** The page was scrolled to these offsets. */
  scroll(x: number, y: number): void;
  /** A key was pressed. Only its class is kept. */
  key(key: string): void;
  /** The samples so far, in time order. */
  samples(): TraceSample[];
  /** Starts again: the page counts as shown now, scrolled to the given offsets. */
  restart(scroll?: { x: number; y: number }): void;
}

/**
 * Creates a recorder. `clock` gives the time in milliseconds (`performance.now`). A page that is
 * shown already scrolled starts with one scroll sample, so that the proof of read knows where
 * the reading began.
 */
export function createRecorder(clock: () => number, scroll?: { x: number; y: number }): Recorder {
  let start = clock();
  let samples: TraceSample[] = [];

  function time(): number {
    const elapsed = Math.max(0, Math.round(clock() - start));
    return Math.max(elapsed, samples.at(-1)?.t ?? 0);
  }

  function add(sample: TraceSample): void {
    const last = samples.at(-1);
    const isMove = sample.kind === "m" || sample.kind === "t" || sample.kind === "s";
    if (isMove && last?.kind === sample.kind && sample.t - last.t < MOVE_INTERVAL_MS) {
      // The latest place of a fast run of moves replaces the one just before it.
      samples[samples.length - 1] = { ...sample, t: last.t };
      return;
    }
    samples.push(sample);
    if (samples.length > MEMORY_SAMPLES) {
      try {
        samples = thinTrace(samples, {
          maxSamples: MEMORY_SAMPLES / 2,
          maxLength: Number.MAX_SAFE_INTEGER,
        }).samples;
      } catch {
        // Nothing more can be dropped: the proof will say so when it is made.
      }
    }
  }

  function restart(at?: { x: number; y: number }): void {
    start = clock();
    samples = [];
    if (at && (at.x > 0 || at.y > 0)) {
      samples.push({ kind: "s", t: 0, x: coordinate(at.x), y: coordinate(at.y) });
    }
  }

  restart(scroll);

  return {
    pointer: (kind, x, y) => add({ kind, t: time(), x: coordinate(x), y: coordinate(y) }),
    touch: (kind, x, y) => add({ kind, t: time(), x: coordinate(x), y: coordinate(y) }),
    scroll: (x, y) => add({ kind: "s", t: time(), x: coordinate(x), y: coordinate(y) }),
    key: (key) => add({ kind: "k", t: time(), key: keyClass(key) }),
    samples: () => [...samples],
    restart,
  };
}

/** What a proof is made from when a button was pressed. */
export interface PressInput {
  surface: ProofSurface;
  /** The samples up to now (`Recorder.samples`). */
  samples: readonly TraceSample[];
  /** The time of the press, for a press that left no sample (`Recorder` time, milliseconds). */
  now: number;
  button: { id: ProofButton; text: string; rect: Rect };
  viewport: { width: number; height: number };
  /** The page coordinate where the text that was consented to ends; null if unknown. */
  policyEnd: number | null;
  /**
   * True when the browser reports the press as made without a pointer (`click` with
   * `detail === 0`): the keyboard, or assistive technology.
   */
  withoutPointer: boolean;
}

/** Why a proof could not be made. */
export class ProofError extends Error {
  override readonly name = "ProofError";
}

function within(rect: Rect, sample: TraceSample): boolean {
  return (
    sample.kind !== "k" &&
    sample.x >= rect.x &&
    sample.x <= rect.x + rect.width &&
    sample.y >= rect.y &&
    sample.y <= rect.y + rect.height
  );
}

/**
 * Finds the press in the samples: the last pointer release or touch end within the button whose
 * pointer down or touch start was within it too; for a press without a pointer, the last Enter
 * or Space. Returns the samples up to and including the press, and how it was made.
 */
function pressOf(
  input: PressInput,
): { samples: TraceSample[]; activation: Activation } | undefined {
  const { samples, button } = input;
  if (!input.withoutPointer) {
    for (let index = samples.length - 1; index >= 0; index--) {
      const sample = samples[index];
      if (sample?.kind !== "u" && sample?.kind !== "e") continue;
      const down = sample.kind === "u" ? "d" : "a";
      const kept = samples.slice(0, index + 1);
      const began = kept.findLast((entry) => entry.kind === down);
      if (began && within(button.rect, began) && within(button.rect, sample)) {
        return { samples: kept, activation: sample.kind === "u" ? "pointer" : "touch" };
      }
      break;
    }
  }
  const index = samples.findLastIndex(
    (sample) => sample.kind === "k" && (sample.key === "e" || sample.key === "s"),
  );
  // A key press counts only if nothing but its own release lies between it and the press.
  if (index !== -1 && samples.slice(index + 1).every((sample) => sample.kind === "s")) {
    return { samples: samples.slice(0, index + 1), activation: "keyboard" };
  }
  return undefined;
}

/**
 * Makes the proof of consent for a pressed button (protocol §7). The trace ends with the press.
 * A press that left no sample of its own, as assistive technology makes it, is recorded as one
 * key press of class Enter at the time of the press: the least the format can say, and a valid
 * proof. Throws {@link ProofError} if the trace cannot be made to fit the limits.
 */
export function proofOfPress(input: PressInput): ConsentProof {
  const found = pressOf(input);
  let samples: TraceSample[];
  let activation: Activation;
  if (found) {
    ({ samples, activation } = found);
  } else {
    const last = input.samples.at(-1)?.t ?? 0;
    samples = [...input.samples, { kind: "k", t: Math.max(last, Math.round(input.now)), key: "e" }];
    activation = "keyboard";
  }
  const press = samples.at(-1);
  if (!press || press.t > MAX_TRACE_TIME_MS) {
    throw new ProofError("The page was open for too long");
  }
  let thinned: { samples: TraceSample[]; dropped: number };
  let trace: string;
  try {
    thinned = thinTrace(samples);
    trace = encodeTrace(thinned.samples);
  } catch {
    throw new ProofError("The interaction cannot be recorded within the limits");
  }
  const summary = summarizeTrace(thinned.samples);
  const text = buttonText(input.button.text);
  if (text === "") throw new ProofError("The button has no text");
  const viewport = {
    width: coordinate(input.viewport.width),
    height: coordinate(input.viewport.height),
  };
  const policyEnd = input.policyEnd === null ? null : coordinate(input.policyEnd);
  return {
    v: 0,
    surface: input.surface,
    trace,
    dropped: thinned.dropped,
    summary,
    viewport,
    policyEnd,
    endReached:
      policyEnd !== null && endOfPolicyReached(policyEnd, viewport.height, summary.maxScrollY),
    button: { id: input.button.id, text, rect: input.button.rect },
    activation,
    landing: press.kind === "k" ? null : { x: press.x, y: press.y },
    pressedAt: press.t,
  };
}

/** The parts of a browser window a recorder listens to. */
export interface RecorderWindow {
  scrollX: number;
  scrollY: number;
  innerWidth: number;
  innerHeight: number;
  performance: { now(): number };
  addEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions,
  ): void;
}

/** A recorder bound to a window. */
export interface PageRecorder {
  /** Makes the proof for a press on `button`; `policy` is the element that holds the text. */
  proof(press: {
    surface: ProofSurface;
    id: ProofButton;
    button: Element;
    text: string;
    policy: Element | null;
    withoutPointer: boolean;
  }): ConsentProof;
  /** The page counts as shown anew: earlier samples are dropped. */
  restart(): void;
  /** Stops listening and drops the samples. */
  stop(): void;
}

/**
 * Records the interaction with the page in `host` from now on: pointer movement, touch and
 * scroll gestures and the classes of key presses, each with its time. Mouse and pen arrive as
 * pointer events, touch as touch events; a pointer event of a touch is not counted twice.
 */
export function recordPage(host: RecorderWindow): PageRecorder {
  const clock = (): number => host.performance.now();
  const recorder = createRecorder(clock, { x: host.scrollX, y: host.scrollY });
  let shownAt = clock();
  let at = { x: host.scrollX, y: host.scrollY };

  // The browser tells of a scroll after it happened, sometimes after the next press. Every
  // sample is therefore preceded by where the page is scrolled to, if that has changed.
  const scrolled = (): void => {
    if (host.scrollX === at.x && host.scrollY === at.y) return;
    at = { x: host.scrollX, y: host.scrollY };
    recorder.scroll(at.x, at.y);
  };
  const pointer =
    (kind: "m" | "d" | "u") =>
    (event: Event): void => {
      const { pointerType, pageX, pageY } = event as PointerEvent;
      if (pointerType === "touch") return;
      scrolled();
      recorder.pointer(kind, pageX, pageY);
    };
  const touch =
    (kind: "a" | "t" | "e") =>
    (event: Event): void => {
      const point = (event as TouchEvent).changedTouches[0];
      if (!point) return;
      scrolled();
      recorder.touch(kind, point.pageX, point.pageY);
    };
  const key = (event: Event): void => {
    scrolled();
    recorder.key((event as KeyboardEvent).key);
  };
  const listeners: [string, (event: Event) => void][] = [
    ["pointermove", pointer("m")],
    ["pointerdown", pointer("d")],
    ["pointerup", pointer("u")],
    ["touchstart", touch("a")],
    ["touchmove", touch("t")],
    ["touchend", touch("e")],
    ["scroll", scrolled],
    ["keydown", key],
  ];
  const options = { capture: true, passive: true };
  for (const [type, listener] of listeners) host.addEventListener(type, listener, options);

  return {
    proof(press) {
      const scroll = { x: host.scrollX, y: host.scrollY };
      const policyBox = press.policy?.getBoundingClientRect();
      return proofOfPress({
        surface: press.surface,
        samples: recorder.samples(),
        now: clock() - shownAt,
        button: {
          id: press.id,
          text: press.text,
          rect: pageRect(press.button.getBoundingClientRect(), scroll),
        },
        viewport: { width: host.innerWidth, height: host.innerHeight },
        policyEnd: policyBox ? Math.ceil(policyBox.bottom + scroll.y) : null,
        withoutPointer: press.withoutPointer,
      });
    },
    restart() {
      shownAt = clock();
      at = { x: host.scrollX, y: host.scrollY };
      recorder.restart(at);
    },
    stop() {
      for (const [type, listener] of listeners) host.removeEventListener(type, listener, options);
      recorder.restart();
    },
  };
}
