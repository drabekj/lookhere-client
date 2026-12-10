import { calm, shiftTime, type Hold } from "@lookhere/format";

/** One TTS clip for one mark: `atMs` = the mark time, `durMs` = the clip length at 1x. */
export type Clip = { markId: string; atMs: number; durMs: number; text: string };

/**
 * A clip on the timeline of the video with holds. Clips play at 1x from their mark and are never
 * cut, so `tempo` is 1, `shiftedMs` is 0 and `cut` is false (the fields stay for old readers).
 */
export type Placed = { markId: string; startMs: number; tempo: number; endMs: number; text: string; shiftedMs: number; cut: boolean };

/** A hold and the clip that needs it (`markId`, for the warning). */
export type PlannedHold = Hold & { markId: string };

/**
 * Visible changes on the clock of the video without holds.
 * `frames`: times of changed video frames and pointer moves; a time less than RUN_GAP_MS after the
 * one before it belongs to the same animation. `points`: times that are always a new change
 * (clicks, typing, page loads, annotations, marks).
 */
export type Changes = { frames: number[]; points: number[] };

/** Frames closer than this belong to one animation (spec: "gap between frames < 200 ms"). */
export const RUN_GAP_MS = 200;

/** First frame at or after `e` that starts a new animation (the frame before it is >= RUN_GAP_MS earlier). */
function firstNewFrame(frames: number[], e: number): number {
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    if (f < e) continue;
    if (i === 0 || f - frames[i - 1]! >= RUN_GAP_MS) return f;
  }
  return Infinity;
}

/**
 * Pacing (docs/specs/2026-12-07-narration-pacing.md): each clip plays at 1x from its mark. After
 * the clip end E the viewer gets calm(clip) ms before the next mark, the next new visible change
 * or the video end (whichever is first, H). When H is too early, the video gets frozen frames at H
 * (a hold) and all later times move. `frameMs` puts holds on the frame grid: a hold starts at the
 * frame start at or before H and its length is whole frames.
 */
export function placeClips(clips: Clip[], changes: Changes, videoMs: number, frameMs = 1): { placed: Placed[]; holds: PlannedHold[] } {
  const sorted = [...clips].sort((a, b) => a.atMs - b.atMs);
  const frames = [...changes.frames].sort((a, b) => a - b);
  const points = [...changes.points].sort((a, b) => a - b);
  const holds: PlannedHold[] = [];
  const placed: Placed[] = [];
  sorted.forEach((c, i) => {
    const atMs = Math.min(c.atMs, videoMs);
    const startMs = shiftTime(atMs, holds);
    placed.push({ markId: c.markId, startMs, tempo: 1, endMs: startMs + c.durMs, text: c.text, shiftedMs: 0, cut: false });
    const e = atMs + c.durMs;
    const next = sorted[i + 1]?.atMs ?? Infinity;
    const h = Math.max(atMs, Math.min(next, firstNewFrame(frames, e), points.find((p) => p >= e) ?? Infinity, videoMs));
    // On the frame grid the hold starts at the frame start at or before H; the calm counts from there.
    const at = Math.floor(h / frameMs) * frameMs;
    const need = e + calm(c.durMs) - at;
    if (h < e + calm(c.durMs)) holds.push({ atMs: at, addMs: Math.ceil(need / frameMs) * frameMs, markId: c.markId });
  });
  return { placed, holds };
}
