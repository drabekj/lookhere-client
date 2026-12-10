import type { RecordingEvent } from "@lookhere/format/browser";

// The agent cursor (spec 7c). It shows for every pointer use: a click, a hover (the pointer rests) and an
// activate (Enter or Space right after the pointer got there). It never pops up at the target: it fades in
// where it was last shown (first use: a far point toward the frame center) and travels in. Passing moves
// open no window, but inside a window they are the path. Scroll, navigation and typing alone: no cursor.

/** A window opens at most this long before the target time (fade in + travel). */
export const APPROACH_MAX_MS = 1200;
/** After a click or activate the cursor stays this long, then fades out over FADE_OUT_MS. */
export const LINGER_MS = 1200;
export const FADE_OUT_MS = 250;
export const FADE_IN_MS = 150;
/** A hover: the pointer rests at least this long... */
export const HOVER_MIN_MS = 500;
/** ...and the cursor stays at most this long (or until the next scroll or navigation). */
export const HOVER_MAX_MS = 3000;
/** Activate: Enter or Space this soon after the last move. */
const ACTIVATE_MS = 1000;
const ACTIVATE_KEYS = new Set(["Enter", " ", "Space", "Spacebar"]);
/** Travel time by distance (Fitts-like), clamped to this range. */
const MOVE_MIN_MS = 400;
const MOVE_MAX_MS = 1000;
/** Arc: the curve bulges by this share of the distance at its middle. */
const ARC = 0.08;
/** First use: enter from this share of the frame size away from the target, toward the center. */
export const ENTRY_SHARE = 0.35;
/** Moves closer than this are the same spot (a rest, or already on the target). */
const NEAR_PX = 12;
/** At most this many recorded moves are the path of one travel (the last ones). */
const MAX_WAYPOINTS = 8;
/** Press: the arrow scales to PRESS_SCALE for PRESS_MS at a click, then back over PRESS_BACK_MS. */
export const PRESS_SCALE = 0.9;
export const PRESS_MS = 120;
const PRESS_BACK_MS = 80;
/** Click ring: grows from the tip over this long. */
export const RIPPLE_MS = 500;
/** Click: the element box flashes this long (or until the content moves). */
export const FLASH_MS = 900;
/** Input: the field box shows from t to t + FIELD_MS. Inputs into the same field in that time join. */
export const FIELD_MS = 1200;

type Rect = { x: number; y: number; w: number; h: number };
type Action = Extract<RecordingEvent, { type: "action" }>;

/** A click, for the ripple at the tip and the flash on the element box. The flash ends at `flashUntil`. */
export type CursorClick = { t: number; x: number; y: number; rect?: Rect; flashUntil: number };
/** Typing into one field, from `t` until `until`. */
export type CursorField = { t: number; until: number; selector: string; rect: Rect };

/** One pointer use: the cursor gets to (x, y) at `at` and stays until `until`. */
type Stop = { at: number; x: number; y: number; until: number; click: boolean };

/**
 * The travel to one stop. Path = start, recorded moves, target (`px`/`py`, cumulative length `pl`);
 * with no recorded moves it is an arc through the control point (`cx`, `cy`).
 */
type Segment = {
  at: number;
  x: number;
  y: number;
  px: number[];
  py: number[];
  pl: number[];
  cx: number;
  cy: number;
  travelFrom: number;
  /** Fade-in start, or NaN when the run goes on from the previous stop. */
  showFrom: number;
  /** The previous stop in the same run, or NaN. */
  prevAt: number;
  /** The previous stop was a click (for its press while the cursor waits there). */
  prevClick: boolean;
  click: boolean;
  until: number;
  last: boolean;
};

/** Built once per recording; the lookups at `t` do a binary search and allocate nothing. */
export type CursorTrack = {
  segs: Segment[];
  segStarts: Float64Array;
  clicks: CursorClick[];
  clickTs: Float64Array;
  fields: CursorField[];
  fieldTs: Float64Array;
  /** The longest field span, so the field lookup knows how far back to look. */
  maxFieldMs: number;
  /** Reused by `highlightsAt`: slot objects and the result array. */
  slots: CursorHighlight[];
  shown: CursorHighlight[];
};

/** Where the cursor is at `t`. Written in place by `cursorAt`. `scale` is the press (1 = normal). */
export type CursorPos = { x: number; y: number; opacity: number; scale: number };

export const newCursorPos = (): CursorPos => ({ x: 0, y: 0, opacity: 1, scale: 1 });

/** Travel time for a path length in video px: 400 ms when close, 1000 ms at most. */
export function moveMs(dist: number): number {
  return Math.min(MOVE_MAX_MS, Math.max(MOVE_MIN_MS, MOVE_MIN_MS + 200 * Math.log2(1 + dist / 40)));
}

/** The point of an action: its x/y, or the center of its rect. */
function pointOf(a: Action): { x: number; y: number } | undefined {
  if (a.x !== undefined && a.y !== undefined) return { x: a.x, y: a.y };
  if (a.rect) return { x: a.rect.x + a.rect.w / 2, y: a.rect.y + a.rect.h / 2 };
  return undefined;
}

/** Index of the last value <= t in a sorted array, or -1. */
function lastAtOrBefore(ts: Float64Array, t: number): number {
  let lo = 0;
  let hi = ts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid]! <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** First value > t in a sorted array, or Infinity. */
function firstAfter(ts: Float64Array, t: number): number {
  const i = lastAtOrBefore(ts, t) + 1;
  return i < ts.length ? ts[i]! : Infinity;
}

const near = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by) < NEAR_PX;

/** The pointer uses, in time order: clicks, activates and hovers. */
function stopsOf(sorted: RecordingEvent[], moves: { t: number; x: number; y: number }[], cuts: Float64Array): Stop[] {
  const stops: Stop[] = [];
  const uses: number[] = [];
  let lastMove: { t: number; x: number; y: number } | undefined;
  for (const e of sorted) {
    if (e.type !== "action") continue;
    if (e.kind === "move" && e.x !== undefined && e.y !== undefined) lastMove = { t: e.t, x: e.x, y: e.y };
    else if (e.kind === "click") {
      const p = pointOf(e);
      if (!p) continue;
      stops.push({ at: e.t, x: p.x, y: p.y, until: e.t + LINGER_MS, click: true });
      uses.push(e.t);
      // The pointer is on the click now: an older move is not where an Enter lands.
      lastMove = undefined;
    } else if (e.kind === "keypress" && ACTIVATE_KEYS.has(e.value ?? "") && lastMove && e.t - lastMove.t <= ACTIVATE_MS) {
      stops.push({ at: e.t, x: lastMove.x, y: lastMove.y, until: e.t + LINGER_MS, click: false });
      uses.push(e.t);
    }
  }
  const useTs = Float64Array.from(uses);
  // Hovers: a move, then no move farther than NEAR_PX for HOVER_MIN_MS, and no click or activate in that time.
  for (let i = 0; i < moves.length; ) {
    const m = moves[i]!;
    let j = i + 1;
    while (j < moves.length && near(moves[j]!.x, moves[j]!.y, m.x, m.y)) j++;
    const restEnd = j < moves.length ? moves[j]!.t : Infinity;
    const usedSoon = firstAfter(useTs, m.t - 1e-9) - m.t < HOVER_MIN_MS;
    if (restEnd - m.t >= HOVER_MIN_MS && !usedSoon) {
      const until = Math.min(m.t + HOVER_MAX_MS, restEnd, firstAfter(cuts, m.t));
      stops.push({ at: m.t, x: m.x, y: m.y, until, click: false });
    }
    i = j;
  }
  return stops.sort((a, b) => a.at - b.at);
}

/**
 * The cursor data from the events. `frame` = the video size (the first entry point stays inside it).
 * Highlights end at the first scroll or navigation (any kind) after them: the content may have moved.
 */
export function cursorTrack(events: RecordingEvent[], frame: { width: number; height: number }): CursorTrack {
  const { width: W, height: H } = frame;
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const moves: { t: number; x: number; y: number }[] = [];
  const cutTimes: number[] = [];
  for (const e of sorted) {
    if (e.type === "navigation" || (e.type === "action" && e.kind === "scroll")) cutTimes.push(e.t);
    else if (e.type === "action" && e.kind === "move" && e.x !== undefined && e.y !== undefined) moves.push({ t: e.t, x: e.x, y: e.y });
  }
  const cuts = Float64Array.from(cutTimes);
  const moveTs = Float64Array.from(moves, (m) => m.t);

  const clicks: CursorClick[] = [];
  const fields: CursorField[] = [];
  const open = new Map<string, CursorField>();
  for (const e of sorted) {
    if (e.type !== "action") continue;
    if (e.kind === "click") {
      const p = pointOf(e);
      if (p) clicks.push({ t: e.t, x: p.x, y: p.y, rect: e.rect, flashUntil: Math.min(e.t + FLASH_MS, firstAfter(cuts, e.t)) });
    } else if (e.kind === "input" && e.rect) {
      const until = Math.min(e.t + FIELD_MS, firstAfter(cuts, e.t));
      const prev = open.get(e.selector);
      if (prev && e.t < prev.until) {
        prev.until = until;
        prev.rect = e.rect;
      } else {
        const f = { t: e.t, until, selector: e.selector, rect: e.rect };
        fields.push(f);
        open.set(e.selector, f);
      }
    }
  }

  const segs: Segment[] = [];
  let spot: { x: number; y: number } | undefined;
  stopsOf(sorted, moves, cuts).forEach((s, i) => {
    const prev = segs[i - 1];
    // Start: where the cursor was last shown, else a far entry point toward the frame center.
    const sx = spot ? spot.x : s.x + (s.x <= W / 2 ? 1 : -1) * ENTRY_SHARE * W;
    const sy = spot ? spot.y : s.y + (s.y <= H / 2 ? 1 : -1) * ENTRY_SHARE * H;
    const px = [Math.min(W, Math.max(0, sx))];
    const py = [Math.min(H, Math.max(0, sy))];
    // The path: recorded moves in the window (after the previous stop), not on the start or the target.
    const after = prev ? prev.at : -Infinity;
    const hi = lastAtOrBefore(moveTs, s.at - 1e-9);
    let lo = hi;
    while (lo >= 0 && moves[lo]!.t >= s.at - APPROACH_MAX_MS && moves[lo]!.t > after) lo--;
    for (let k = Math.max(lo + 1, hi - MAX_WAYPOINTS + 1); k <= hi; k++) {
      const m = moves[k]!;
      if (near(m.x, m.y, px[px.length - 1]!, py[py.length - 1]!) || near(m.x, m.y, s.x, s.y)) continue;
      px.push(m.x);
      py.push(m.y);
    }
    px.push(s.x);
    py.push(s.y);
    const pl = [0];
    for (let k = 1; k < px.length; k++) pl.push(pl[k - 1]! + Math.hypot(px[k]! - px[k - 1]!, py[k]! - py[k - 1]!));
    const len = pl[pl.length - 1]!;
    let travelFrom = s.at - moveMs(len);
    const fresh = Math.max(s.at - APPROACH_MAX_MS, travelFrom - FADE_IN_MS);
    const merged = !!prev && fresh <= prev.until + FADE_OUT_MS;
    if (merged) travelFrom = Math.max(travelFrom, prev.at);
    // Arc (only for a straight travel): control point off the middle by 2x the bulge, to the left or right.
    const side = i % 2 === 0 ? 1 : -1;
    const x0 = px[0]!;
    const y0 = py[0]!;
    segs.push({
      at: s.at,
      x: s.x,
      y: s.y,
      px,
      py,
      pl,
      cx: (x0 + s.x) / 2 - (s.y - y0) * 2 * ARC * side,
      cy: (y0 + s.y) / 2 + (s.x - x0) * 2 * ARC * side,
      travelFrom,
      showFrom: merged ? NaN : fresh,
      prevAt: merged ? prev.at : NaN,
      prevClick: merged && prev.click,
      click: s.click,
      until: s.until,
      last: true,
    });
    if (merged) prev.last = false;
    spot = s;
  });

  let maxFieldMs = 0;
  for (const f of fields) maxFieldMs = Math.max(maxFieldMs, f.until - f.t);
  return {
    segs,
    segStarts: Float64Array.from(segs, (s) => (Number.isNaN(s.showFrom) ? s.prevAt : s.showFrom)),
    clicks,
    clickTs: Float64Array.from(clicks, (c) => c.t),
    fields,
    fieldTs: Float64Array.from(fields, (f) => f.t),
    maxFieldMs,
    slots: [],
    shown: [],
  };
}

/** When the cursor shows: one range per run (fade in to fade out end). For the speed-up: play these at normal speed. */
export function cursorWindows(track: CursorTrack): { fromMs: number; toMs: number }[] {
  const out: { fromMs: number; toMs: number }[] = [];
  let from = 0;
  for (const s of track.segs) {
    if (!Number.isNaN(s.showFrom)) from = s.showFrom;
    if (s.last) out.push({ fromMs: from, toMs: s.until + FADE_OUT_MS });
  }
  return out;
}

const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

/** Arrow scale for the press of a click `age` ms ago. */
function press(age: number): number {
  if (!(age >= 0)) return 1;
  if (age < PRESS_MS) return PRESS_SCALE;
  if (age < PRESS_MS + PRESS_BACK_MS) return PRESS_SCALE + ((1 - PRESS_SCALE) * (age - PRESS_MS)) / PRESS_BACK_MS;
  return 1;
}

/** Writes the point at share `u` (0..1) of the travel into `out`. */
function pathAt(s: Segment, u: number, out: CursorPos) {
  const n = s.px.length;
  if (n === 2) {
    // Straight travel: a quadratic arc.
    const a = (1 - u) * (1 - u);
    const b = 2 * u * (1 - u);
    const c = u * u;
    out.x = a * s.px[0]! + b * s.cx + c * s.x;
    out.y = a * s.py[0]! + b * s.cy + c * s.y;
    return;
  }
  const d = u * s.pl[n - 1]!;
  let k = 1;
  while (k < n - 1 && s.pl[k]! < d) k++;
  const span = s.pl[k]! - s.pl[k - 1]!;
  const f = span > 0 ? (d - s.pl[k - 1]!) / span : 1;
  out.x = s.px[k - 1]! + (s.px[k]! - s.px[k - 1]!) * f;
  out.y = s.py[k - 1]! + (s.py[k]! - s.py[k - 1]!) * f;
}

/**
 * Writes the cursor at `t` into `out`. Returns false when hidden (no pointer use near `t`).
 * Reduced motion: no travel, at the target for the window (in a run it waits at the previous spot until the travel time).
 */
export function cursorAt(track: CursorTrack, t: number, reduced: boolean, out: CursorPos): boolean {
  const i = lastAtOrBefore(track.segStarts, t);
  if (i < 0) return false;
  const s = track.segs[i]!;
  out.scale = 1;
  if (t > s.at) {
    // After the last stop of a run: stay, then fade out.
    if (t >= s.until + FADE_OUT_MS) return false;
    out.x = s.x;
    out.y = s.y;
    out.opacity = t < s.until ? 1 : 1 - (t - s.until) / FADE_OUT_MS;
    if (!reduced && s.click) out.scale = press(t - s.at);
    return true;
  }
  out.opacity = Number.isNaN(s.showFrom) ? 1 : Math.min(1, (t - s.showFrom) / FADE_IN_MS);
  const waiting = t < s.travelFrom;
  if (reduced) {
    const hold = !Number.isNaN(s.prevAt) && waiting;
    out.x = hold ? s.px[0]! : s.x;
    out.y = hold ? s.py[0]! : s.y;
    return true;
  }
  if (waiting) {
    out.x = s.px[0]!;
    out.y = s.py[0]!;
  } else pathAt(s, easeInOut(s.at > s.travelFrom ? (t - s.travelFrom) / (s.at - s.travelFrom) : 1), out);
  if (t === s.at && s.click) out.scale = PRESS_SCALE;
  else if (s.prevClick) out.scale = press(t - s.prevAt);
  return true;
}

/**
 * What shows at `t`: the click ripple (`progress` 0..1 = ring size, at x/y), the click flash on the element box,
 * and the field outline while typing (`rect`). Video px.
 */
export type CursorHighlight = {
  kind: "ripple" | "flash" | "field";
  x: number;
  y: number;
  progress: number;
  opacity: number;
  rect: Rect | undefined;
};

/** The next reused slot in `track.shown`, filled in place. */
function push(track: CursorTrack, kind: CursorHighlight["kind"], x: number, y: number, progress: number, opacity: number, rect?: Rect) {
  const i = track.shown.length;
  const slot = (track.slots[i] ??= { kind, x, y, progress, opacity, rect });
  slot.kind = kind;
  slot.x = x;
  slot.y = y;
  slot.progress = progress;
  slot.opacity = opacity;
  slot.rect = rect;
  track.shown.push(slot);
}

/**
 * The highlights at `t`. Reduced motion: a static ring, no growth or fade.
 * The result array and its items are reused: the next call overwrites them, so read them before calling again.
 */
export function highlightsAt(track: CursorTrack, t: number, reduced: boolean): CursorHighlight[] {
  const { clicks, fields } = track;
  track.shown.length = 0;
  for (let i = lastAtOrBefore(track.clickTs, t); i >= 0; i--) {
    const c = clicks[i]!;
    const age = t - c.t;
    if (age >= FLASH_MS) break;
    if (age < RIPPLE_MS) {
      const p = age / RIPPLE_MS;
      push(track, "ripple", c.x, c.y, reduced ? 1 : p, reduced ? 1 : 1 - p);
    }
    if (c.rect && t < c.flashUntil) {
      // Full for the first 30%, then a linear fade.
      const p = age / FLASH_MS;
      push(track, "flash", c.x, c.y, p, p < 0.3 ? 1 : 1 - (p - 0.3) / 0.7, c.rect);
    }
  }
  for (let i = lastAtOrBefore(track.fieldTs, t); i >= 0; i--) {
    const f = fields[i]!;
    if (t - f.t >= track.maxFieldMs) break;
    if (t < f.until) push(track, "field", 0, 0, 1, 1, f.rect);
  }
  return track.shown;
}
