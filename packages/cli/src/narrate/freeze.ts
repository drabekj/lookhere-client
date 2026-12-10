import { execFile } from "node:child_process";
import { findFfmpeg } from "@lookhere/recorder";

/**
 * mpdecimate drops frames that look like the one before (block based, so a small change on a
 * big page still counts); showinfo prints the kept ones. The recorder writes a constant 25 fps
 * mp4 that repeats the last frame while the page does not change: those repeats are dropped.
 */
const FILTER = "mpdecimate=hi=64*4:lo=64*2:frac=0,showinfo";
/** A gap between kept frames this long (or more) is frozen (spec section 4). */
const MIN_FROZEN_MS = 1500;

export type Frozen = { fromMs: number; toMs: number };

const sec = (v: string) => Math.round(Number(v) * 1000);

/** Times (ms) of the frames that mpdecimate kept (the frames that changed), from the showinfo lines. */
export function parseKept(stderr: string): number[] {
  return [...stderr.matchAll(/Parsed_showinfo.*? pts_time:([\d.]+)/g)].map((m) => sec(m[1]!));
}

/**
 * Frozen spans from the stderr of the mpdecimate + showinfo run: a gap of 1.5 s or more
 * between two kept frames, and from the last kept frame to the video end (`videoMs`, else the
 * `Duration:` line). Spans that touch (one kept frame between them) join into one.
 */
export function parseFreezes(stderr: string, videoMs?: number): Frozen[] {
  const dur = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr);
  const endMs = videoMs ?? (dur ? (Number(dur[1]) * 3600 + Number(dur[2]) * 60) * 1000 + sec(dur[3]!) : undefined);
  const kept = parseKept(stderr);
  if (kept.length === 0) return [];
  if (endMs !== undefined) kept.push(endMs);
  const out: Frozen[] = [];
  for (let i = 1; i < kept.length; i++) {
    const [fromMs, toMs] = [kept[i - 1]!, kept[i]!];
    if (toMs - fromMs < MIN_FROZEN_MS) continue;
    const last = out.at(-1);
    if (last && last.toMs === fromMs) last.toMs = toMs;
    else out.push({ fromMs, toMs });
  }
  return out;
}

/** The mpdecimate + showinfo run; resolves the stderr, or undefined when ffmpeg is missing or fails. */
function decimate(videoPath: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      findFfmpeg(),
      ["-hide_banner", "-nostats", "-i", videoPath, "-vf", FILTER, "-fps_mode", "passthrough", "-f", "null", "-"],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
      (err, _stdout, stderr) => resolve(err ? undefined : String(stderr)),
    );
  });
}

/** Times (ms) of the frames where the screen changes. Undefined when ffmpeg is missing or fails. */
export async function keptFrames(videoPath: string): Promise<number[] | undefined> {
  const stderr = await decimate(videoPath);
  return stderr === undefined ? undefined : parseKept(stderr);
}

/**
 * The parts of the video where the screen does not change. Undefined when ffmpeg is missing
 * or fails: the caller then keeps the old auto skips.
 */
export async function detectFrozen(videoPath: string, videoMs?: number): Promise<Frozen[] | undefined> {
  const stderr = await decimate(videoPath);
  return stderr === undefined ? undefined : parseFreezes(stderr, videoMs);
}
