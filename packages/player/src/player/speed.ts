import { calm, type Annotation, type RecordingEvent, type Manifest, type Mark, type Skip } from "@lookhere/format/browser";
import { cursorWindows, type CursorTrack } from "./cursorPath";
import { INTRO_FADE_MS, introOf } from "./IntroCard";

/** A part of the video that plays fast. Never cut: only the rate changes. */
export type SpeedSegment = { fromMs: number; toMs: number; rate: number; reason: string };

/** Rate of a sped-up part (agent, dull and auto). */
export const SPEED_RATE = 4;
/** Highest effective rate (user rate x segment rate). */
export const MAX_RATE = 16;
/** Shorter pieces are not worth a rate jump. */
export const MIN_SEGMENT_MS = 1200;
/** Quiet parts (nothing said, done or shown, but the screen may move, e.g. a page loads) play slower than frozen parts. */
export const QUIET_RATE = 2;
/** A quiet part must be at least this long, so short pauses between steps keep the normal speed. */
export const MIN_QUIET_MS = 2500;

// Protected padding around evidence, in ms.
const ERROR_PAD_MS = 1000;
const MARK_BEFORE_MS = 300;
const MARK_AFTER_MS = 800;
const ACTION_PAD_MS = 400;
// Narration starts this early: the boost drops one render after the cue starts.
const CUE_LEAD_MS = 250;

type Range = { fromMs: number; toMs: number };
type Piece = Range & { reason: string; rate: number };

export type SpeedInput = {
  skips: Skip[];
  marks: Mark[];
  events: RecordingEvent[];
  annotations: Annotation[];
  cues: { startMs: number; endMs: number }[];
  /** Protected time from t=0 for the intro card (see introProtectMs). */
  introMs?: number;
  /** True when narration audio plays. With no cues (not loaded yet, or none), nothing plays fast. */
  narration?: boolean;
  /** Also play quiet parts (nothing said, done or shown) at QUIET_RATE. The player turns it on. */
  quiet?: boolean;
  durationMs: number;
  /** The agent cursor (see cursorPath), built with the real video size (the manifest viewport). */
  cursor: CursorTrack;
};

function skipReason(s: Skip): string {
  if (s.reason?.trim()) return s.reason.trim();
  return s.source === "auto" ? "screen does not change" : "marked boring by the agent";
}

/** Agent skips, auto skips and dull mark spans (mark to next mark, or to the end). */
function candidates(input: SpeedInput): Piece[] {
  const out: Piece[] = input.skips.map((s) => ({ fromMs: s.fromMs, toMs: s.toMs, reason: skipReason(s), rate: SPEED_RATE }));
  const marks = [...input.marks].sort((a, b) => a.atMs - b.atMs);
  marks.forEach((m, i) => {
    if (!m.dull) return;
    const toMs = marks[i + 1]?.atMs ?? input.durationMs;
    out.push({ fromMs: m.atMs, toMs, reason: `dull step: ${m.label}`, rate: SPEED_RATE });
  });
  return out;
}

/**
 * Quiet parts: the whole video is a candidate at QUIET_RATE; the protected ranges cut out what is
 * said, done or shown, and only pieces >= MIN_QUIET_MS stay (e.g. waiting for a page to load).
 */
function quiet(input: SpeedInput): Piece[] {
  return [{ fromMs: 0, toMs: input.durationMs, reason: "waiting, nothing happens", rate: QUIET_RATE }];
}

/** Ranges that must play at the user rate: narration and its calm, intro, annotations and evidence. */
function protectedRanges(input: SpeedInput): Range[] {
  const out: Range[] = [];
  // After each cue the calm (as `lookhere narrate` plans it) stays at the user rate: the viewer gets time to see the fact.
  for (const c of input.cues) out.push({ fromMs: c.startMs - CUE_LEAD_MS, toMs: c.endMs + calm(c.endMs - c.startMs) });
  if (input.introMs) out.push({ fromMs: 0, toMs: input.introMs });
  for (const a of input.annotations) out.push({ fromMs: a.fromMs, toMs: a.toMs });
  for (const m of input.marks) out.push({ fromMs: m.atMs - MARK_BEFORE_MS, toMs: m.atMs + MARK_AFTER_MS });
  for (const e of input.events) {
    if (e.type === "error" || (e.type === "console" && e.level === "error")) {
      out.push({ fromMs: e.t - ERROR_PAD_MS, toMs: e.t + ERROR_PAD_MS });
    } else if (e.type === "action" && e.kind !== "move") {
      // Moves count only through the cursor windows below (hover, travel).
      out.push({ fromMs: e.t - ACTION_PAD_MS, toMs: e.t + ACTION_PAD_MS });
    }
  }
  // The whole cursor window (travel in, click or hover, linger) plays at normal speed.
  out.push(...cursorWindows(input.cursor));
  return out;
}

/** Sorted union. Reasons of overlapping pieces join with ", ". */
function union(pieces: Piece[]): Piece[] {
  const sorted = pieces.filter((p) => p.toMs > p.fromMs).sort((a, b) => a.fromMs - b.fromMs);
  const out: Piece[] = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last && p.fromMs <= last.toMs) {
      last.toMs = Math.max(last.toMs, p.toMs);
      last.rate = Math.max(last.rate, p.rate);
      if (!last.reason.split(", ").includes(p.reason)) last.reason += `, ${p.reason}`;
    } else out.push({ ...p });
  }
  return out;
}

/** `piece` minus all `holes` (sorted by fromMs). */
function subtract(piece: Piece, holes: Range[]): Piece[] {
  const out: Piece[] = [];
  let from = piece.fromMs;
  for (const h of holes) {
    if (h.toMs <= from) continue;
    if (h.fromMs >= piece.toMs) break;
    if (h.fromMs > from) out.push({ ...piece, fromMs: from, toMs: h.fromMs });
    from = Math.max(from, h.toMs);
    if (from >= piece.toMs) return out;
  }
  if (from < piece.toMs) out.push({ ...piece, fromMs: from, toMs: piece.toMs });
  return out;
}

/**
 * The parts that play fast: union of agent skips, dull mark spans and auto skips, minus the
 * protected ranges, clamped to the video, pieces >= MIN_SEGMENT_MS. Sorted, no overlap. Pure.
 */
export function speedSegments(input: SpeedInput): SpeedSegment[] {
  // Narration follows the video rate: without its cues we cannot keep it out of the fast parts.
  if (input.narration && input.cues.length === 0) return [];
  const end = input.durationMs;
  const clamped = candidates(input).map((p) => ({ ...p, fromMs: Math.max(0, p.fromMs), toMs: Math.min(end, p.toMs) }));
  const holes = protectedRanges(input).sort((a, b) => a.fromMs - b.fromMs);
  const fast = union(clamped)
    .flatMap((p) => subtract(p, holes))
    .filter((p) => p.toMs - p.fromMs >= MIN_SEGMENT_MS);
  // Quiet parts fill only the time that no fast part covers.
  const slow = (input.quiet ? quiet(input) : [])
    .flatMap((p) => subtract(p, [...holes, ...fast].sort((a, b) => a.fromMs - b.fromMs)))
    .filter((p) => p.toMs - p.fromMs >= MIN_QUIET_MS);
  return [...fast, ...slow].sort((a, b) => a.fromMs - b.fromMs);
}

/** How long the intro card protects from t=0 (card + fade), or undefined when it has none. */
export function introProtectMs(m: Manifest): number | undefined {
  const intro = introOf(m);
  return intro ? intro.durMs + INTRO_FADE_MS : undefined;
}

/** The segment at `ms`, or undefined. `fromMs` is inside, `toMs` is not. */
export function segmentAt(segments: SpeedSegment[], ms: number): SpeedSegment | undefined {
  return segments.find((s) => ms >= s.fromMs && ms < s.toMs);
}

/** Wall-clock ms saved at user rate 1: each segment takes 1/rate of its length. */
export function timeSavedMs(segments: SpeedSegment[]): number {
  return segments.reduce((sum, s) => sum + (s.toMs - s.fromMs) * (1 - 1 / s.rate), 0);
}

/** Effective rate inside a segment, capped at MAX_RATE. */
export function fastRate(userRate: number, segmentRate: number): number {
  return Math.min(MAX_RATE, userRate * segmentRate);
}
