import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { Recording } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";

const run = promisify(execFile);

/** Look for the poster at least this long after the first real navigation. */
export const POSTER_WINDOW_MS = 10_000;
/** One sample every STEP_MS. */
export const STEP_MS = 500;
/** Sample size: small gray frames are enough to tell blank from content. */
const W = 64;
const H = 36;
/** Pixel std-dev below this = blank (a white page with a scrollbar edge is ~4). */
export const BLANK_STD = 8;
/** Mean pixel change below this to the next sample = the page has settled (no skeleton or spinner). */
export const STABLE_DIFF = 1;
/** One frame at 25 fps: the last time ffmpeg can still read a frame. */
const FRAME_MS = 40;
const TIMEOUT_MS = 15_000;

export type PosterRange = { fromMs: number; toMs: number };

/**
 * Where to look for the poster: from the first http(s) navigation to the later of
 * (the first action or mark after it) and (+POSTER_WINDOW_MS), inside the video.
 * Undefined if there is no http(s) navigation: then frame 0 is already a real page.
 * Recordings often start on about:blank (a white frame), and SPAs paint late.
 */
export function posterRange(recording: Recording, durationMs: number): PosterRange | undefined {
  const nav = recording.events.find((e) => e.type === "navigation" && /^https?:/i.test(e.url));
  if (!nav) return undefined;
  const after = [
    ...recording.events.filter((e) => e.type === "action" && e.kind !== "move" && e.t >= nav.t).map((e) => e.t),
    ...recording.marks.filter((m) => m.atMs >= nav.t).map((m) => m.atMs),
  ];
  const end = Math.max(nav.t + POSTER_WINDOW_MS, after.length ? Math.min(...after) : 0);
  const last = Math.max(0, durationMs - FRAME_MS);
  return { fromMs: Math.min(nav.t, last), toMs: Math.min(end, last) };
}

function std(f: Uint8Array): number {
  let sum = 0;
  for (const v of f) sum += v;
  const mean = sum / f.length;
  let sq = 0;
  for (const v of f) sq += (v - mean) ** 2;
  return Math.sqrt(sq / f.length);
}

function diff(a: Uint8Array, b: Uint8Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i]! - b[i]!);
  return d / a.length;
}

/**
 * Index of the poster among gray samples: the first non-blank one that is stable (same as the
 * next sample), else the first non-blank one, else the last one. -1 if there are no samples.
 */
export function pickPoster(samples: Uint8Array[]): number {
  const content = samples.map((f) => std(f) >= BLANK_STD);
  const stable = samples.findIndex((f, i) => content[i] && i + 1 < samples.length && diff(f, samples[i + 1]!) < STABLE_DIFF);
  if (stable >= 0) return stable;
  const first = content.indexOf(true);
  return first >= 0 ? first : samples.length - 1;
}

/** Poster time (ms): one ffmpeg call samples the range every STEP_MS, then pickPoster. Undefined on error. */
export async function posterTimeMs(videoPath: string, range: PosterRange): Promise<number | undefined> {
  if (!existsSync(videoPath)) return undefined;
  try {
    const args = ["-hide_banner", "-loglevel", "error", "-ss", (range.fromMs / 1000).toFixed(3), "-i", videoPath];
    args.push("-t", ((range.toMs - range.fromMs + FRAME_MS) / 1000).toFixed(3));
    args.push("-vf", `fps=${1000 / STEP_MS},scale=${W}:${H},format=gray`, "-f", "rawvideo", "pipe:1");
    const { stdout } = await run(findFfmpeg(), args, { encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: TIMEOUT_MS });
    const n = W * H;
    const samples = Array.from({ length: Math.floor(stdout.length / n) }, (_, i) => stdout.subarray(i * n, (i + 1) * n));
    const i = pickPoster(samples);
    return i < 0 ? undefined : Math.min(range.fromMs + i * STEP_MS, range.toMs);
  } catch {
    return undefined;
  }
}

/** One JPEG frame at `atMs`, or undefined if there is no video or ffmpeg fails (the poster is optional). */
export async function posterFrame(videoPath: string, atMs: number): Promise<Buffer | undefined> {
  if (!existsSync(videoPath)) return undefined;
  try {
    const args = ["-hide_banner", "-loglevel", "error", "-ss", (atMs / 1000).toFixed(3), "-i", videoPath];
    args.push("-frames:v", "1", "-q:v", "4", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1");
    const { stdout } = await run(findFfmpeg(), args, { encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: TIMEOUT_MS });
    return stdout.length > 2 && stdout[0] === 0xff && stdout[1] === 0xd8 ? stdout : undefined;
  } catch {
    return undefined;
  }
}
