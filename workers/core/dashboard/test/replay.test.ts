import type { TraceSample } from "@consentedge/schema";
import { expect, test } from "vitest";
import {
  polyline,
  replayExtent,
  replayFrame,
  seconds,
  viewportRect,
} from "../src/shared/lib/replay.ts";

const SAMPLES: TraceSample[] = [
  { kind: "s", t: 400, x: 0, y: 600 },
  { kind: "m", t: 650, x: 300, y: 880 },
  { kind: "k", t: 700, key: "t" },
  { kind: "d", t: 786, x: 312, y: 905 },
  { kind: "u", t: 871, x: 312, y: 905 },
];

const PROOF = {
  viewport: { width: 1280, height: 720 },
  button: {
    id: "allow_selected",
    text: "Allow selected",
    rect: { x: 280, y: 890, width: 160, height: 40 },
  },
  policyEnd: 1200,
  summary: { maxScrollY: 600 },
} as never;

test("the drawing covers everything that was recorded", () => {
  // The window scrolled to 600 shows down to 1320, which is below the end of the policy.
  expect(replayExtent(PROOF, SAMPLES)).toEqual({ width: 1280, height: 1320 });
  expect(replayExtent(PROOF, [...SAMPLES, { kind: "m", t: 900, x: 1500, y: 2000 }])).toEqual({
    width: 1500,
    height: 2000,
  });
  expect(
    replayExtent(
      { ...(PROOF as object), policyEnd: 5000, summary: { maxScrollY: 0 } } as never,
      [],
    ),
  ).toEqual({ width: 1280, height: 5000 });
});

test("before the first sample nothing has happened", () => {
  expect(replayFrame(SAMPLES, 0)).toEqual({
    index: 0,
    scroll: { x: 0, y: 0 },
    pointer: null,
    pressed: false,
    path: [],
    keys: 0,
  });
});

test("a frame is the state after every sample up to its time", () => {
  expect(replayFrame(SAMPLES, 400)).toMatchObject({ index: 1, scroll: { x: 0, y: 600 } });
  expect(replayFrame(SAMPLES, 786)).toMatchObject({
    index: 4,
    pointer: { x: 312, y: 905 },
    pressed: true,
    keys: 1,
    path: [
      { x: 300, y: 880 },
      { x: 312, y: 905 },
    ],
  });
  const end = replayFrame(SAMPLES, 10_000);
  expect(end).toMatchObject({ index: 5, pressed: false, scroll: { x: 0, y: 600 } });
  expect(end.path).toHaveLength(3);
});

test("a touch presses and releases like a pointer", () => {
  const touch: TraceSample[] = [
    { kind: "a", t: 10, x: 5, y: 5 },
    { kind: "t", t: 20, x: 6, y: 6 },
    { kind: "e", t: 30, x: 6, y: 6 },
  ];
  expect(replayFrame(touch, 20).pressed).toBe(true);
  expect(replayFrame(touch, 30).pressed).toBe(false);
});

test("helpers for the drawing", () => {
  expect(
    polyline([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]),
  ).toBe("1,2 3,4");
  expect(viewportRect({ x: 0, y: 600 }, { width: 1280, height: 720 })).toEqual({
    x: 0,
    y: 600,
    width: 1280,
    height: 720,
  });
  expect([seconds(0), seconds(871), seconds(61_250)]).toEqual(["0.0", "0.9", "61.3"]);
});
