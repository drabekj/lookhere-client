// Action sounds: which soft UI sound plays when, in recording ms (= video time). Pure, no audio here.
import type { RecordingEvent } from "@lookhere/format/browser";
import type { Cue } from "./vtt";
import { seeded, typedNavTimeline, type TypedNav } from "./typedNav";

export { MIN_TYPING_ROOM_MS, TYPING_LEAD_MS } from "./typedNav";

export type SoundKind = "click" | "tick" | "key" | "submit";
/** One planned sound. `rate` = buffer playbackRate (pitch), `gain` = level before the master gain. */
export type Sound = { t: number; kind: SoundKind; rate: number; gain: number };

/** Base level per kind. Each kind has its own buffer. */
export const GAIN: Record<SoundKind, number> = { click: 1.6, tick: 0.45, key: 0.5, submit: 0.6 };
/** Pitch of a scroll tick: a bit lower for up, a bit higher for down (like the reference sample). */
export const RATE_UP = 0.96;
export const RATE_DOWN = 1.06;
/** A named key press (Enter, Tab...) plays the key buffer at this rate. */
export const KEY_RATE = 1;
/** URL submit: 2 notes this far apart, the second higher (~490 -> ~586 Hz in the reference sample). */
export const SUBMIT_GAP_MS = 70;
export const SUBMIT_RISE = 586 / 490;
const SUBMIT_SECOND_GAIN = 0.7;
/** Random pitch change per tick, +- this share. Seeded, so the same on every play. */
export const JITTER = 0.03;
/** Level inside a caption cue, so the voice stays on top. */
export const DUCK = 0.45;
/** A flick (instant jump, or an old recording without ticks): 3 ticks this far apart. */
export const FLICK_GAP_MS = 35;
const FLICK_GAINS = [1, 0.6, 0.35];

type ActionEvent = Extract<RecordingEvent, { type: "action" }>;

// Scroll gesture fields (schema 1.4.0) are optional: old recordings do not have them.
function scrollSounds(e: ActionEvent, out: Sound[]) {
  const base = typeof e.y === "number" && typeof e.fromY === "number" && e.y !== e.fromY ? (e.y < e.fromY ? RATE_UP : RATE_DOWN) : 1;
  const ticks = e.ticks ?? [];
  const flick = ticks.length < 2 || e.durMs === 0;
  const offsets = flick ? FLICK_GAINS.map((_, i) => i * FLICK_GAP_MS) : ticks;
  offsets.forEach((o, i) => {
    out.push({
      t: e.t + o,
      kind: "tick",
      rate: base * (1 + JITTER * seeded(e.t, i)),
      gain: GAIN.tick * (flick ? FLICK_GAINS[i]! : 1),
    });
  });
}

/** Typing keys (from the shared timeline), then the submit at S: 2 notes, the second higher. */
function urlSounds(nav: TypedNav, out: Sound[]) {
  const { S } = nav;
  for (const { t, i } of nav.keys) {
    out.push({ t, kind: "key", rate: 1 + 0.04 * seeded(S, i), gain: GAIN.key * (0.85 + 0.15 * seeded(S, 50 + i)) });
  }
  out.push({ t: S, kind: "submit", rate: 1, gain: GAIN.submit });
  out.push({ t: S + SUBMIT_GAP_MS, kind: "submit", rate: SUBMIT_RISE, gain: GAIN.submit * SUBMIT_SECOND_GAIN });
}

/**
 * The sounds for a recording, sorted by t. Click at its t, scroll ticks, named keys,
 * a typed URL (keys + submit). Ducked inside caption cues.
 */
export function soundPlan(events: readonly RecordingEvent[], cues: readonly Cue[]): Sound[] {
  const out: Sound[] = [];
  // Typed URLs: the same timeline as the address pill on the video.
  for (const nav of typedNavTimeline(events)) urlSounds(nav, out);
  for (const e of events) {
    if (e.type !== "action") continue;
    if (e.kind === "click") out.push({ t: e.t, kind: "click", rate: 1, gain: GAIN.click });
    else if (e.kind === "scroll") scrollSounds(e, out);
    // The recorder sends only named keys (Enter, Tab, arrows...) and Ctrl/Meta shortcuts.
    else if (e.kind === "keypress" && e.value) out.push({ t: e.t, kind: "key", rate: KEY_RATE, gain: GAIN.key });
    // input, move: no sound (keep it calm; input has no keystroke times). Only a typed URL types.
  }
  out.sort((a, b) => a.t - b.t);
  if (cues.length) {
    for (const s of out) {
      if (cues.some((c) => s.t >= c.startMs && s.t <= c.endMs)) s.gain *= DUCK;
    }
  }
  return out;
}
