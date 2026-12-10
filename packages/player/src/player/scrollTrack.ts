import type { RecordingEvent } from "@lookhere/format/browser";

/** A short gesture still slides for this long, so the eye can follow it. */
export const SCROLL_MIN_MS = 250;
/** The indicator stays this long after the slide ends. */
export const SCROLL_LINGER_MS = 300;
/** Fade in at the start and fade out at the end, each this long. */
export const SCROLL_FADE_MS = 150;
/** A jump with no known start shows as a short pulse of this length (no slide). */
export const SCROLL_PULSE_MS = 400;
/** Old recordings (no `durMs`): scroll events closer than this join into one gesture. */
const JOIN_MS = 400;

export type ScrollAxis = "y" | "x";
/** Scroll direction: 1 = down (or right), -1 = up (or left), 0 = unknown (a jump, see SCROLL_PULSE_MS). */
export type ScrollDir = 1 | -1 | 0;
/** One scroll gesture. */
export type ScrollGesture = { t: number; durMs: number; axis: ScrollAxis; dir: ScrollDir };
/** What the indicator shows at a time. `progress` 0..1 = thumb from its start end to its far end (0.5 for a pulse). */
export type ScrollState = { axis: ScrollAxis; dir: ScrollDir; progress: number; opacity: number };

type ScrollAction = Extract<RecordingEvent, { type: "action" }>;

/**
 * Scroll gestures from the events, in time order.
 * New recordings (1.4.0) have `fromX`/`fromY` and `durMs`. Old ones have only the end position:
 * the start is the end of the scroll before it (0, 0 for the first), and close events join.
 * A scroll with no known start (the start equals the end, often an element's first scroll) is a
 * still gesture (dir 0): the sound plays, so the picture shows a short pulse.
 */
export function scrollGestures(events: readonly RecordingEvent[]): ScrollGesture[] {
  const out: ScrollGesture[] = [];
  let lastSelector: string | undefined;
  // Last end position per scroll target, for old recordings.
  const last = new Map<string, { x: number; y: number }>();
  const scrolls = events.filter((e): e is ScrollAction => e.type === "action" && e.kind === "scroll").sort((a, b) => a.t - b.t);
  for (const e of scrolls) {
    const x = e.x ?? 0;
    const y = e.y ?? 0;
    const prev = last.get(e.selector) ?? { x: 0, y: 0 };
    last.set(e.selector, { x, y });
    const dx = x - (e.fromX ?? prev.x);
    const dy = y - (e.fromY ?? prev.y);
    if (dx === 0 && dy === 0) {
      out.push({ t: e.t, durMs: 0, axis: "y", dir: 0 });
      continue;
    }
    const axis: ScrollAxis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    const dir = (axis === "x" ? dx : dy) > 0 ? 1 : -1;
    const g: ScrollGesture = { t: e.t, durMs: e.durMs ?? 0, axis, dir };
    const before = out[out.length - 1];
    const sameTarget = lastSelector === e.selector;
    lastSelector = e.selector;
    if (e.durMs === undefined && before && sameTarget && before.axis === axis && before.dir === dir && e.t - (before.t + before.durMs) <= JOIN_MS) {
      before.durMs = e.t - before.t;
      continue;
    }
    out.push(g);
  }
  return out;
}

/** Slide time of a gesture. */
function slideMs(g: ScrollGesture): number {
  return Math.max(g.durMs, SCROLL_MIN_MS);
}

/** The time the indicator for `g` is gone. */
export function scrollEndMs(g: ScrollGesture): number {
  if (g.dir === 0) return g.t + SCROLL_PULSE_MS;
  return g.t + slideMs(g) + SCROLL_LINGER_MS;
}

/** Ease out: fast start, soft stop. */
function easeOut(p: number): number {
  return 1 - (1 - p) ** 3;
}

/**
 * The indicator at `t`: the latest gesture whose window holds `t`, or undefined.
 * `reduced` (prefers-reduced-motion): no slide, the thumb sits at its far end and only fades.
 */
export function scrollAt(gestures: readonly ScrollGesture[], t: number, reduced = false): ScrollState | undefined {
  for (let i = gestures.length - 1; i >= 0; i--) {
    const g = gestures[i]!;
    if (g.t > t) continue;
    const end = scrollEndMs(g);
    if (t >= end) continue;
    const since = t - g.t;
    const progress = g.dir === 0 ? 0.5 : reduced ? 1 : easeOut(Math.min(1, since / slideMs(g)));
    const opacity = Math.max(0, Math.min(1, since / SCROLL_FADE_MS, (end - t) / SCROLL_FADE_MS));
    return { axis: g.axis, dir: g.dir, progress, opacity };
  }
  return undefined;
}
