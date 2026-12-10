import type { Placed } from "./plan.js";

/** `HH:MM:SS.mmm`. */
function stamp(ms: number): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

/** One line, with the characters WebVTT cue text does not allow as is escaped. */
function cueText(t: string): string {
  return t.replace(/\s+/g, " ").trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** WebVTT captions: one cue per mark (id = mark id). Clips with no time left (cut at the start) are left out. */
export function toVtt(placed: Placed[]): string {
  const cues = placed
    .filter((p) => p.endMs > p.startMs)
    .map((p) => `${p.markId}\n${stamp(p.startMs)} --> ${stamp(p.endMs)}\n${cueText(p.text)}\n`);
  return ["WEBVTT\n", ...cues].join("\n");
}
