// Narration pacing (narrate holds). Browser-safe: the CLI narrate and the player speed-up use it.

/** Shortest and longest calm after a narration clip, in ms. */
export const CALM_MIN_MS = 700;
export const CALM_MAX_MS = 1500;

/** The calm after a clip of `clipMs`: 20% of the clip, kept in 700..1500 ms. The viewer gets this time before the next change. */
export function calm(clipMs: number): number {
  return Math.min(CALM_MAX_MS, Math.max(CALM_MIN_MS, Math.round(0.2 * clipMs)));
}

/**
 * Frozen frames that `lookhere narrate` put in the video: `addMs` ms at `atMs`. `atMs` is on the
 * clock of the video without holds. Each time at or after `atMs` moves `addMs` later.
 */
export type Hold = { atMs: number; addMs: number };

const sorted = (holds: Hold[]) => [...holds].sort((a, b) => a.atMs - b.atMs);

/** A time of the video without holds -> the same moment in the video with the holds. */
export function shiftTime(t: number, holds: Hold[]): number {
  let out = t;
  for (const h of holds) if (t >= h.atMs) out += h.addMs;
  return out;
}

/** Undo of `shiftTime`. A time inside a hold (frozen frames) goes back to the hold point. */
export function unshiftTime(t: number, holds: Hold[]): number {
  let offset = 0;
  for (const h of sorted(holds)) {
    const from = h.atMs + offset;
    if (t < from) break;
    if (t < from + h.addMs) return h.atMs;
    offset += h.addMs;
  }
  return t - offset;
}
