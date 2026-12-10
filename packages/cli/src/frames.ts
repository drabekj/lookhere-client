import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { formatTime, type Recording } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";
import { CliError, EXIT } from "./errors.js";
import { checkFrames, type FramesOptions, type Out } from "./core/read.js";

const run = promisify(execFile);

/** `labels`: overview only, true if the time labels were drawn on the tiles. */
export type Frame = { path: string; times: number[]; labels?: boolean };

const FPS = 25;
const TILE_WIDTH = 640;
/** drawtext needs a font file on macOS (no fontconfig default). First one that exists. */
const FONTS = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
  "/Library/Fonts/Arial.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
];

let drawtext: Promise<boolean> | undefined;
/** True if this ffmpeg has the drawtext filter (Homebrew's default build has no freetype). */
function hasDrawtext(ffmpeg: string): Promise<boolean> {
  return (drawtext ??= run(ffmpeg, ["-hide_banner", "-filters"]).then(
    (r) => /\bdrawtext\b/.test(r.stdout),
    () => false,
  ));
}

async function ffmpeg(args: string[]): Promise<void> {
  try {
    await run(findFfmpeg(), ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr?.trim().split("\n").pop();
    throw new CliError(EXIT.usage, `ffmpeg failed: ${stderr || (err as Error).message.split("\n")[0]}`);
  }
}

function checkVideo(videoPath: string): void {
  if (!existsSync(videoPath) || statSync(videoPath).size === 0) {
    throw new CliError(EXIT.usage, "This recording has no video (no video.mp4).");
  }
}

/** Escapes a value for a filter option inside single quotes (`:` and `'` and `\`). */
function filterText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/:/g, "\\:");
}

/** The time of frame `i` of 9: the middle of each ninth of the video. */
export function overviewTimes(durationMs: number): number[] {
  return Array.from({ length: 9 }, (_, i) => Math.round((durationMs * (i + 0.5)) / 9));
}

/** A 3x3 grid of 9 frames over the whole video, each with its `m:ss` label (if drawtext works). */
export async function overview(videoPath: string, durationMs: number, outDir: string): Promise<Frame> {
  checkVideo(videoPath);
  const times = overviewTimes(durationMs);
  const frames = times.map((t) => Math.floor((t * FPS) / 1000));
  const filters = [`select='${frames.map((n) => `eq(n\\,${n})`).join("+")}'`, `scale=${TILE_WIDTH}:-2`];
  const font = FONTS.find((f) => existsSync(f));
  const labels = !!font && (await hasDrawtext(findFfmpeg()));
  if (labels) {
    // After select, drawtext's `n` counts the selected frames: one label per tile.
    times.forEach((t, i) =>
      filters.push(
        `drawtext=fontfile='${filterText(font!)}':text='${filterText(formatTime(t))}':enable='eq(n\\,${i})'` +
          ":x=12:y=12:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=6",
      ),
    );
  }
  filters.push("tile=3x3");
  const path = join(outDir, "overview.jpg");
  await ffmpeg(["-i", videoPath, "-vf", filters.join(","), "-fps_mode", "passthrough", "-frames:v", "1", "-q:v", "3", path]);
  if (!existsSync(path)) throw new CliError(EXIT.usage, "ffmpeg wrote no overview image.");
  return { path, times, labels };
}

/** One full-size JPG per time (ms). Times after the end use the last frame. */
export async function framesAt(videoPath: string, durationMs: number, times: number[], outDir: string): Promise<Frame[]> {
  checkVideo(videoPath);
  const out: Frame[] = [];
  for (const t of times) {
    const at = Math.max(0, Math.min(t, durationMs - 1000 / FPS));
    const path = join(outDir, `frame-${t}.jpg`);
    await ffmpeg(["-ss", (at / 1000).toFixed(3), "-i", videoPath, "-frames:v", "1", "-q:v", "3", path]);
    if (!existsSync(path)) throw new CliError(EXIT.usage, `ffmpeg wrote no frame at ${t} ms.`);
    out.push({ path, times: [t] });
  }
  return out;
}

function frameText(f: Frame): string {
  if (f.labels === undefined) return f.path;
  const line = `${f.path}  tiles (left to right, top to bottom): ${f.times.map(formatTime).join(" ")}`;
  return f.labels ? line : `${line}\n(labels not drawn: ffmpeg has no drawtext)`;
}

/** Writes JPG files to `out`: a 3x3 overview grid, or one frame per time. */
export async function readFrames(ex: Recording, videoPath: string, f: FramesOptions, out: string): Promise<Out & { frames: Frame[] }> {
  checkFrames(f);
  const d = ex.manifest.durationMs;
  const frames = f.at ? await framesAt(videoPath, d, f.at, out) : [await overview(videoPath, d, out)];
  return { frames, json: frames, text: frames.map(frameText).join("\n") };
}
