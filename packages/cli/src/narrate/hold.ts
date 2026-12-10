import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { shiftTime, type Annotation, type Hold, type Mark, type RecordingEvent } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";
import { CliError, EXIT } from "../errors.js";
import { ffprobePath, hasAudio, lastLine, probeMs } from "./mix.js";
import type { Changes } from "./plan.js";

const run = promisify(execFile);

/** The recorder writes 25 fps: holds are whole frames of 40 ms. */
export const FPS = 25;
export const FRAME_MS = 1000 / FPS;

/**
 * Visible changes for `placeClips`, on the clock of the video without holds.
 * Frames: the frames mpdecimate kept (`kept`) and pointer moves (the player draws the cursor).
 * Points: clicks, typing, keys, scrolls, page loads (start and commit), annotation starts and
 * marks. Blur annotations only hide things, so they are not a change. Console and network are not on screen.
 */
export function videoChanges(o: { kept: number[]; events: RecordingEvent[]; annotations: Annotation[]; marks: Mark[] }): Changes {
  const frames = [...o.kept];
  const points: number[] = [];
  for (const e of o.events) {
    if (e.type === "action") (e.kind === "move" ? frames : points).push(e.t);
    else if (e.type === "navigation") points.push(...(e.startT !== undefined ? [e.startT] : []), e.t);
  }
  for (const a of o.annotations) if (a.shape !== "blur") points.push(a.fromMs);
  for (const m of o.marks) points.push(m.atMs);
  const sort = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);
  return { frames: sort(frames), points: sort(points) };
}

type Json = Record<string, unknown>;

/** The time data of a recording folder as raw JSON (fields this version does not know stay). */
export type Timed = { events: Json[]; marks: Json[]; annotations: Json[]; comments: Json[]; skips: Json[] };

/**
 * All absolute times through `f`: event `t` and navigation `startT`, mark and comment `atMs`,
 * annotation and skip `fromMs`/`toMs`. Relative fields (scroll `durMs`, `ticks`, network
 * `durationMs`) stay. `toMsById`: annotation ends to use as they are (undo of grown annotations).
 */
export function retime(d: Timed, f: (t: number) => number, toMsById?: Map<string, number>): Timed {
  const at = (o: Json, ...keys: string[]): Json => {
    const out = { ...o };
    for (const k of keys) if (typeof out[k] === "number") out[k] = f(out[k] as number);
    return out;
  };
  return {
    events: d.events.map((e) => at(e, "t", "startT")),
    marks: d.marks.map((m) => at(m, "atMs")),
    annotations: d.annotations.map((a) => {
      const out = at(a, "fromMs", "toMs");
      const keep = toMsById?.get(String(a.id));
      if (keep !== undefined) out.toMs = keep;
      return out;
    }),
    comments: d.comments.map((c) => at(c, "atMs")),
    skips: d.skips.map((s) => at(s, "fromMs", "toMs")),
  };
}

/** Holds at the same point join (their lengths add up); sorted by time. */
function joined(holds: Hold[]): Hold[] {
  const out: Hold[] = [];
  for (const h of [...holds].sort((a, b) => a.atMs - b.atMs)) {
    const last = out.at(-1);
    if (last && last.atMs === h.atMs) last.addMs += h.addMs;
    else out.push({ ...h });
  }
  return out.filter((h) => h.addMs > 0);
}

/**
 * Key frame times (ms) of the video with holds: the key frames of the raw video, moved by the
 * holds (and 0). A new key frame is a bit sharper than the frame before it, so mpdecimate sees it
 * as a change: at the raw places, the planner has already seen these changes. A key frame
 * anywhere else (in a hold or a still part) would look like a new change.
 */
export function keyTimes(holds: Hold[], rawKeys: number[]): number[] {
  return [...new Set([0, ...rawKeys.map((t) => shiftTime(t, holds))])].sort((a, b) => a - b);
}

/** Key frame times (ms) of a video. */
async function keyFrames(path: string): Promise<number[]> {
  try {
    const { stdout } = await run(ffprobePath(), ["-v", "error", "-select_streams", "v", "-skip_frame", "nokey", "-show_entries", "frame=pts_time", "-of", "csv=p=0", path], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.split("\n").map((l) => parseFloat(l)).filter(Number.isFinite).map((s) => Math.round(s * 1000));
  } catch (err) {
    throw new CliError(EXIT.usage, `ffprobe failed: ${lastLine(err)}`);
  }
}

/**
 * Writes `outPath`: the video `inPath` with frozen frames for each hold. A hold at `atMs` (on the
 * frame grid) repeats the frame before `atMs` for `addMs` (whole frames), so the frame at `atMs`
 * and all later frames come `addMs` later. One decode: `setpts` moves the later frames and `fps`
 * fills each gap with the frame before it; `tpad` adds holds at 0 and at the video end.
 * An audio track (if any) gets silence in the holds. Encode as the recorder does (H.264, 25 fps), but without B-frames.
 */
export async function holdVideo(inPath: string, outPath: string, holds: Hold[]): Promise<void> {
  const hs = joined(holds);
  const videoMs = await probeMs(inPath);
  const frames = (ms: number) => Math.round(ms / FRAME_MS);
  const sum = (xs: Hold[]) => xs.reduce((n, h) => n + h.addMs, 0);
  const head = sum(hs.filter((h) => h.atMs <= 0));
  const tail = sum(hs.filter((h) => h.atMs >= videoMs));
  const inner = hs.filter((h) => h.atMs > 0 && h.atMs < videoMs);
  // Compare with half a frame before the hold, so float rounding of T cannot move a frame to the wrong side.
  const move = inner.map((h) => `gte(T,${(h.atMs - FRAME_MS / 2) / 1000})*${h.addMs / 1000}`).join("+");
  const video = [
    ...(move ? [`setpts='PTS+(${move})/TB'`, `fps=${FPS}`] : []),
    ...(head || tail ? [`tpad=start_mode=clone:start=${frames(head)}:stop_mode=clone:stop=${frames(tail)}`] : []),
    `setpts=N/(${FPS}*TB)`,
  ];
  const chains = [`[0:v]${video.join(",")}[v]`];
  const keys = keyTimes(hs, await keyFrames(inPath));
  const audio = await hasAudio(inPath);
  if (audio) {
    // Audio parts between the inner holds, each padded with silence to its end + the hold.
    const ends = [...inner.map((h) => h.atMs), undefined];
    const parts = ends.map((to, j) => {
      const from = j === 0 ? 0 : inner[j - 1]!.atMs;
      const trim = `atrim=start=${from / 1000}${to !== undefined ? `:end=${to / 1000}` : ""},asetpts=PTS-STARTPTS`;
      return to !== undefined ? `${trim},apad=whole_dur=${(to - from + inner[j]!.addMs) / 1000}` : trim;
    });
    chains.push(`[0:a]asplit=${parts.length}${parts.map((_, j) => `[s${j}]`).join("")}`);
    parts.forEach((p, j) => chains.push(`[s${j}]${p}[p${j}]`));
    const after = [...(head ? [`adelay=${head}:all=1`] : []), ...(tail ? [`apad=pad_dur=${tail / 1000}`] : [])];
    chains.push(`${parts.map((_, j) => `[p${j}]`).join("")}concat=n=${parts.length}:v=0:a=1${after.length ? `,${after.join(",")}` : ""}[a]`);
  }
  // prettier-ignore
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-i", inPath,
    "-filter_complex", chains.join(";"),
    "-map", "[v]", ...(audio ? ["-map", "[a]", "-c:a", "aac", "-b:a", "128k"] : []),
    "-r", String(FPS),
    // No B-frames: with them, the frames just before a change after a still part look changed
    // (mpdecimate and auto skips then see the change up to 2 frames early). Key frames only at
    // `keys` (no scene cuts): a key frame at a new place would look like a change.
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-bf", "0",
    "-x264-params", "keyint=infinite:scenecut=0", "-force_key_frames", keys.map((ms) => (ms / 1000).toFixed(3)).join(","),
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    "-f", "mp4", outPath,
  ];
  try {
    await run(findFfmpeg(), args, { maxBuffer: 16 * 1024 * 1024, timeout: 600_000 });
  } catch (err) {
    throw new CliError(EXIT.usage, `ffmpeg failed: ${lastLine(err)}`);
  }
}
