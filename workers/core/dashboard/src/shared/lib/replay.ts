/**
 * Replays a stored proof of consent (protocol §7): where the pointer or touch was at a moment,
 * how far the page was scrolled, and the extent of the page the drawing has to show. Pure: the
 * decoded samples in, positions out.
 */
import type { ConsentProof, Point, Rect, TraceSample } from "@consentedge/schema";

/** The part of the page a replay draws: from the top left to the farthest thing recorded. */
export interface Extent {
  width: number;
  height: number;
}

/** The extent of a proof: its viewport, its button, the end of the policy and every sample. */
export function replayExtent(
  proof: Pick<ConsentProof, "viewport" | "button" | "policyEnd" | "summary">,
  samples: readonly TraceSample[],
): Extent {
  let width = Math.max(proof.viewport.width, proof.button.rect.x + proof.button.rect.width);
  let height = Math.max(
    proof.viewport.height + proof.summary.maxScrollY,
    proof.button.rect.y + proof.button.rect.height,
    proof.policyEnd ?? 0,
  );
  for (const sample of samples) {
    if (sample.kind === "k") continue;
    if (sample.kind === "s") {
      width = Math.max(width, sample.x + proof.viewport.width);
      height = Math.max(height, sample.y + proof.viewport.height);
    } else {
      width = Math.max(width, sample.x);
      height = Math.max(height, sample.y);
    }
  }
  return { width: Math.max(1, Math.ceil(width)), height: Math.max(1, Math.ceil(height)) };
}

/** What a replay shows at one moment. */
export interface Frame {
  /** How many samples have happened. */
  index: number;
  /** The scroll offsets of the page. */
  scroll: Point;
  /** Where the pointer or the touch was last; null before the first such sample. */
  pointer: Point | null;
  /** True while a pointer button or a touch is down. */
  pressed: boolean;
  /** The way of the pointer or touch so far, as points in page coordinates. */
  path: Point[];
  /** Key presses so far. */
  keys: number;
}

/** The state of the page after every sample up to and including time `t` (milliseconds). */
export function replayFrame(samples: readonly TraceSample[], t: number): Frame {
  const frame: Frame = {
    index: 0,
    scroll: { x: 0, y: 0 },
    pointer: null,
    pressed: false,
    path: [],
    keys: 0,
  };
  for (const sample of samples) {
    if (sample.t > t) break;
    frame.index += 1;
    if (sample.kind === "k") {
      frame.keys += 1;
    } else if (sample.kind === "s") {
      frame.scroll = { x: sample.x, y: sample.y };
    } else {
      frame.pointer = { x: sample.x, y: sample.y };
      frame.path.push(frame.pointer);
      if (sample.kind === "d" || sample.kind === "a") frame.pressed = true;
      if (sample.kind === "u" || sample.kind === "e") frame.pressed = false;
    }
  }
  return frame;
}

/** The points of a path as the `points` attribute of an SVG polyline. */
export function polyline(path: readonly Point[]): string {
  return path.map((point) => `${point.x},${point.y}`).join(" ");
}

/** The part of the page the browser window showed for a scroll position. */
export function viewportRect(scroll: Point, viewport: { width: number; height: number }): Rect {
  return { x: scroll.x, y: scroll.y, width: viewport.width, height: viewport.height };
}

/** Milliseconds as seconds with one decimal, e.g. `0.9`. */
export function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}
