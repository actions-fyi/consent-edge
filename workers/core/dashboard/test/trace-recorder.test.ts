import { decodeTrace, MAX_TRACE_SAMPLES, verifyProof } from "@consentedge/schema";
import type { Rect, TraceSample } from "@consentedge/schema";
import { expect, test } from "vitest";
import {
  buttonText,
  createRecorder,
  keyClass,
  MOVE_INTERVAL_MS,
  pageRect,
  ProofError,
  proofOfPress,
  recordPage,
  type PressInput,
  type RecorderWindow,
} from "../src/shared/lib/trace-recorder.ts";

/** A clock the tests move by hand. */
function clock(start = 1000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

const RECT: Rect = { x: 280, y: 890, width: 160, height: 40 };

function press(samples: TraceSample[], more: Partial<PressInput> = {}): PressInput {
  return {
    surface: "portal",
    samples,
    now: samples.at(-1)?.t ?? 0,
    button: { id: "confirm", text: "Allow: Newsletter", rect: RECT },
    viewport: { width: 1280, height: 720 },
    policyEnd: 880,
    withoutPointer: false,
    ...more,
  };
}

test("only the class of a key is kept", () => {
  expect(
    ["Tab", "Enter", " ", "Spacebar", "ArrowDown", "PageUp", "End", "a", "Escape"].map(keyClass),
  ).toEqual(["t", "e", "s", "s", "a", "p", "p", "o", "o"]);
});

test("an element's boundaries are whole pixels that contain it", () => {
  expect(pageRect({ left: 10.4, top: 20.6, right: 110.2, bottom: 60.1 }, { x: 0, y: 500 })).toEqual(
    { x: 10, y: 520, width: 101, height: 41 },
  );
  // A point within the element, rounded as samples are, lies within the rectangle.
  expect(pageRect({ left: -5, top: -5, right: 3, bottom: 3 }, { x: 0, y: 0 })).toEqual({
    x: 0,
    y: 0,
    width: 3,
    height: 3,
  });
});

test("a button's text is kept as one line of at most 80 characters", () => {
  expect(buttonText("  Allow:\n  Newsletter\t ")).toBe("Allow: Newsletter");
  expect(buttonText("x".repeat(200))).toHaveLength(80);
});

test("samples carry the time since the page was shown, in whole milliseconds", () => {
  const time = clock();
  const recorder = createRecorder(time.now);
  time.advance(400.4);
  recorder.scroll(0, 600.2);
  time.advance(250);
  recorder.pointer("m", 300.5, 880.4);
  time.advance(100);
  recorder.key("Tab");
  expect(recorder.samples()).toEqual([
    { kind: "s", t: 400, x: 0, y: 600 },
    { kind: "m", t: 650, x: 301, y: 880 },
    { kind: "k", t: 750, key: "t" },
  ]);
});

test("a page shown already scrolled starts with where the reading began", () => {
  const recorder = createRecorder(clock().now, { x: 0, y: 300 });
  expect(recorder.samples()).toEqual([{ kind: "s", t: 0, x: 0, y: 300 }]);
  expect(createRecorder(clock().now, { x: 0, y: 0 }).samples()).toEqual([]);
});

test("a fast run of moves keeps its latest place, not every step", () => {
  const time = clock();
  const recorder = createRecorder(time.now);
  recorder.pointer("m", 1, 1);
  for (let step = 2; step <= 5; step++) {
    time.advance(MOVE_INTERVAL_MS / 6);
    recorder.pointer("m", step, step);
  }
  time.advance(MOVE_INTERVAL_MS);
  recorder.pointer("m", 9, 9);
  // Presses are never merged, however fast.
  recorder.pointer("d", 9, 9);
  recorder.pointer("u", 9, 9);
  expect(
    recorder
      .samples()
      .map((sample) => sample.kind)
      .join(""),
  ).toBe("mmdu");
  expect(recorder.samples()[0]).toMatchObject({ t: 0, x: 5, y: 5 });
});

test("negative and absurd coordinates are clamped; time never runs backwards", () => {
  let now = 100;
  const recorder = createRecorder(() => now);
  now = 150;
  recorder.pointer("d", -4, 2_000_000);
  now = 120;
  recorder.pointer("u", Number.NaN, 5);
  expect(recorder.samples()).toEqual([
    { kind: "d", t: 50, x: 0, y: 1_000_000 },
    { kind: "u", t: 50, x: 0, y: 5 },
  ]);
});

test("restarting drops what was recorded", () => {
  const time = clock();
  const recorder = createRecorder(time.now);
  recorder.key("a");
  time.advance(500);
  recorder.restart({ x: 0, y: 40 });
  time.advance(10);
  recorder.key("Enter");
  expect(recorder.samples()).toEqual([
    { kind: "s", t: 0, x: 0, y: 40 },
    { kind: "k", t: 10, key: "e" },
  ]);
});

test("a click with the mouse gives a proof that verifies, ending with the press", () => {
  const proof = proofOfPress(
    press([
      { kind: "s", t: 400, x: 0, y: 600 },
      { kind: "m", t: 650, x: 300, y: 880 },
      { kind: "d", t: 786, x: 312, y: 905 },
      { kind: "u", t: 871, x: 312, y: 905 },
      // Whatever came after the press is not part of the proof.
      { kind: "m", t: 900, x: 500, y: 500 },
    ]),
  );
  expect(verifyProof(proof)).toMatchObject({ ok: true });
  expect(proof).toMatchObject({
    surface: "portal",
    button: { id: "confirm", text: "Allow: Newsletter", rect: RECT },
    activation: "pointer",
    landing: { x: 312, y: 905 },
    pressedAt: 871,
    policyEnd: 880,
    endReached: true,
    dropped: 0,
  });
  expect(decodeTrace(proof.trace)?.at(-1)).toEqual({ kind: "u", t: 871, x: 312, y: 905 });
  expect(proof.summary).toMatchObject({ samples: 4, pointerMoves: 1, scrolls: 1, maxScrollY: 600 });
});

test("a touch gives a proof that verifies", () => {
  const proof = proofOfPress(
    press([
      { kind: "a", t: 100, x: 300, y: 900 },
      { kind: "t", t: 130, x: 301, y: 901 },
      { kind: "e", t: 160, x: 301, y: 901 },
    ]),
  );
  expect(verifyProof(proof).ok).toBe(true);
  expect(proof.activation).toBe("touch");
  expect(proof.landing).toEqual({ x: 301, y: 901 });
});

test("a press with the keyboard has no landing point", () => {
  const proof = proofOfPress(
    press(
      [
        { kind: "k", t: 200, key: "t" },
        { kind: "k", t: 500, key: "s" },
      ],
      { withoutPointer: true },
    ),
  );
  expect(verifyProof(proof).ok).toBe(true);
  expect(proof).toMatchObject({ activation: "keyboard", landing: null, pressedAt: 500 });
  expect(proof.summary.inputs).toEqual(["keyboard"]);
});

test("a press that left no sample is one key press: assistive technology", () => {
  const proof = proofOfPress(press([], { now: 1234.6, withoutPointer: true }));
  expect(verifyProof(proof).ok).toBe(true);
  expect(proof).toMatchObject({ activation: "keyboard", landing: null, pressedAt: 1235 });
  expect(proof.trace).toBe("k1235,e");
});

test("a pointer that was not on the button is not passed off as the press", () => {
  // The pointer went down elsewhere: the click cannot have been this pointer on this button.
  const proof = proofOfPress(
    press(
      [
        { kind: "d", t: 100, x: 10, y: 10 },
        { kind: "u", t: 150, x: 300, y: 900 },
      ],
      { now: 160 },
    ),
  );
  expect(verifyProof(proof).ok).toBe(true);
  expect(proof.activation).toBe("keyboard");
  expect(proof.pressedAt).toBe(160);
});

test("the proof of read follows from the scrolling", () => {
  const samples: TraceSample[] = [
    { kind: "d", t: 10, x: 300, y: 900 },
    { kind: "u", t: 20, x: 300, y: 900 },
  ];
  expect(proofOfPress(press(samples, { policyEnd: 721 })).endReached).toBe(false);
  expect(proofOfPress(press(samples, { policyEnd: 720 })).endReached).toBe(true);
  expect(proofOfPress(press(samples, { policyEnd: null }))).toMatchObject({
    policyEnd: null,
    endReached: false,
  });
  expect(verifyProof(proofOfPress(press(samples, { policyEnd: 721 }))).ok).toBe(true);
});

test("a long trace is thinned by the schema package's rule and still verifies", () => {
  const samples: TraceSample[] = [];
  for (let index = 0; index < MAX_TRACE_SAMPLES * 2; index++) {
    samples.push({ kind: "m", t: index * 30, x: index % 900, y: (index * 7) % 900 });
  }
  const end = samples.length * 30;
  samples.push({ kind: "d", t: end, x: 300, y: 900 }, { kind: "u", t: end + 80, x: 300, y: 900 });
  const proof = proofOfPress(press(samples));
  expect(proof.dropped).toBeGreaterThan(0);
  expect(proof.summary.samples).toBeLessThanOrEqual(MAX_TRACE_SAMPLES);
  expect(verifyProof(proof).ok).toBe(true);
});

test("what cannot be recorded within the limits is refused, not forged", () => {
  const day = 86_400_000;
  expect(() =>
    proofOfPress(press([{ kind: "k", t: day + 1, key: "e" }], { withoutPointer: true })),
  ).toThrow(ProofError);
  expect(() =>
    proofOfPress(press([], { button: { id: "confirm", text: " \n ", rect: RECT } })),
  ).toThrow(ProofError);
});

/** A window that keeps its listeners, so that a test can send events. */
function fakeWindow() {
  const listeners = new Map<string, (event: Event) => void>();
  let now = 0;
  const host: RecorderWindow & { emit(type: string, event: object): void; tick(ms: number): void } =
    {
      scrollX: 0,
      scrollY: 0,
      innerWidth: 1280,
      innerHeight: 720,
      performance: { now: () => now },
      addEventListener: (type, listener) => void listeners.set(type, listener),
      removeEventListener: (type) => void listeners.delete(type),
      emit: (type, event) => listeners.get(type)?.(event as Event),
      tick: (ms) => {
        now += ms;
      },
    };
  return { host, listeners };
}

const element = (left: number, top: number, right: number, bottom: number): Element =>
  ({ getBoundingClientRect: () => ({ left, top, right, bottom }) }) as Element;

test("a page is recorded from when it is shown until the press", () => {
  const { host, listeners } = fakeWindow();
  const page = recordPage(host);
  expect([...listeners.keys()].toSorted()).toEqual(
    [
      "keydown",
      "pointerdown",
      "pointermove",
      "pointerup",
      "scroll",
      "touchend",
      "touchmove",
      "touchstart",
    ].toSorted(),
  );
  host.tick(300);
  host.scrollY = 200;
  host.emit("scroll", {});
  host.tick(200);
  host.emit("pointermove", { pointerType: "mouse", pageX: 600, pageY: 500 });
  host.tick(100);
  host.emit("pointerdown", { pointerType: "mouse", pageX: 610, pageY: 510 });
  host.tick(60);
  host.emit("pointerup", { pointerType: "mouse", pageX: 610, pageY: 510 });

  // The switch stands at 590..650 × 300..330 of the window, which is scrolled by 200.
  const proof = page.proof({
    surface: "portal",
    id: "confirm",
    button: element(590, 300, 650, 330),
    text: "Allow: Newsletter",
    policy: element(40, 100, 560, 420),
    withoutPointer: false,
  });
  expect(verifyProof(proof).ok).toBe(true);
  expect(proof).toMatchObject({
    surface: "portal",
    button: { id: "confirm", rect: { x: 590, y: 500, width: 60, height: 30 } },
    activation: "pointer",
    landing: { x: 610, y: 510 },
    viewport: { width: 1280, height: 720 },
    policyEnd: 620,
    endReached: true,
    pressedAt: 660,
  });
  expect(proof.trace).toBe("s300,0,200;m200,600,500;d100,610,510;u60,610,510");

  page.restart();
  host.tick(50);
  host.emit("keydown", { key: "Enter" });
  const second = page.proof({
    surface: "portal",
    id: "confirm",
    button: element(590, 300, 650, 330),
    text: "Allow: Analytics",
    policy: null,
    withoutPointer: true,
  });
  // The page counts as shown anew, still scrolled to where it was.
  expect(second.trace).toBe("s0,0,200;k50,e");
  expect(verifyProof(second).ok).toBe(true);

  page.stop();
  expect(listeners.size).toBe(0);
});

test("a touch is recorded once: its pointer events are not counted as well", () => {
  const { host } = fakeWindow();
  const page = recordPage(host);
  host.tick(100);
  host.emit("pointerdown", { pointerType: "touch", pageX: 600, pageY: 310 });
  host.emit("touchstart", { changedTouches: [{ pageX: 600, pageY: 310 }] });
  host.tick(80);
  host.emit("pointerup", { pointerType: "touch", pageX: 600, pageY: 310 });
  host.emit("touchend", { changedTouches: [{ pageX: 600, pageY: 310 }] });
  const proof = page.proof({
    surface: "portal",
    id: "confirm",
    button: element(590, 300, 650, 330),
    text: "Allow",
    policy: null,
    withoutPointer: false,
  });
  expect(proof.trace).toBe("a100,600,310;e80,600,310");
  expect(proof.activation).toBe("touch");
  expect(verifyProof(proof).ok).toBe(true);
});

test("a scroll the browser has not told of yet is recorded before the press that follows it", () => {
  const { host } = fakeWindow();
  const page = recordPage(host);
  host.tick(200);
  // The page jumped, and the pointer went down before any scroll event was dispatched.
  host.scrollY = 900;
  host.emit("pointerdown", { pointerType: "mouse", pageX: 600, pageY: 1210 });
  host.tick(40);
  host.emit("pointerup", { pointerType: "mouse", pageX: 600, pageY: 1210 });
  // The late event adds nothing: the position is already known.
  host.emit("scroll", {});
  const proof = page.proof({
    surface: "portal",
    id: "confirm",
    button: element(590, 300, 650, 330),
    text: "Allow",
    policy: element(40, 100, 560, 420),
    withoutPointer: false,
  });
  expect(proof.trace).toBe("s200,0,900;d0,600,1210;u40,600,1210");
  expect(proof.summary.maxScrollY).toBe(900);
  expect(proof).toMatchObject({ policyEnd: 1320, endReached: true });
  expect(verifyProof(proof).ok).toBe(true);
});
