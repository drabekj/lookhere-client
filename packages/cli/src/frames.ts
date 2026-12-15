import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { formatTime, type Annotation, type Recording } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";
import { blurFilter, videoSize } from "./blur.js";
import { CliError, EXIT } from "./errors.js";
import { checkFrames, type FramesOptions, type Out } from "./core/read.js";

const run = promisify(execFile);

/**
 * `labels`: overview only, true if the time labels were drawn on the tiles.
 * `blurred`: the number of blur boxes burned into this image (0 = none were on screen).
 */
export type Frame = { path: string; times: number[]; labels?: boolean; blurred?: number };

/** Blur annotations to burn into the frames, and the video size (for the clamp). */
type BlurSpec = { blurs: Annotation[]; frame: { width: number; height: number } };

/** The blur annotations on screen at `ms`, made to cover the whole (one frame) clip. */
function activeAt(blurs: Annotation[], ms: number): Annotation[] {
  return blurs.filter((a) => a.fromMs <= ms && ms <= a.toMs).map((a) => ({ ...a, fromMs: 0, toMs: 1e9 }));
}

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
export async function overview(videoPath: string, durationMs: number, outDir: string, blur?: BlurSpec): Promise<Frame> {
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
  // Only the blurs on screen at a tile: the rest cannot show, and fewer boxes = a shorter graph.
  const shown = blur ? blur.blurs.filter((a) => frames.some((n) => a.fromMs <= (n * 1000) / FPS && (n * 1000) / FPS <= a.toMs)) : [];
  const graph = blur && blurFilter(shown, blur.frame);
  const vf = graph ? ["-filter_complex", `${graph};[out]${filters.join(",")}[grid]`, "-map", "[grid]"] : ["-vf", filters.join(",")];
  await ffmpeg(["-i", videoPath, ...vf, "-fps_mode", "passthrough", "-frames:v", "1", "-q:v", "3", path]);
  if (!existsSync(path)) throw new CliError(EXIT.usage, "ffmpeg wrote no overview image.");
  return { path, times, labels, ...(blur && { blurred: graph ? countBoxes(graph) : 0 }) };
}

/** The number of blur boxes in a blurFilter graph. */
const countBoxes = (graph: string) => graph.match(/boxblur=/g)?.length ?? 0;

/** One full-size JPG per time (ms). Times after the end use the last frame. */
export async function framesAt(videoPath: string, durationMs: number, times: number[], outDir: string, blur?: BlurSpec): Promise<Frame[]> {
  checkVideo(videoPath);
  const out: Frame[] = [];
  for (const t of times) {
    const at = Math.max(0, Math.min(t, durationMs - 1000 / FPS));
    const path = join(outDir, `frame-${t}.jpg`);
    const graph = blur && blurFilter(activeAt(blur.blurs, at), blur.frame);
    const vf = graph ? ["-filter_complex", graph, "-map", "[out]"] : [];
    await ffmpeg(["-ss", (at / 1000).toFixed(3), "-i", videoPath, ...vf, "-frames:v", "1", "-q:v", "3", path]);
    if (!existsSync(path)) throw new CliError(EXIT.usage, `ffmpeg wrote no frame at ${t} ms.`);
    out.push({ path, times: [t], ...(blur && { blurred: graph ? countBoxes(graph) : 0 }) });
  }
  return out;
}

function frameText(f: Frame): string {
  const blurred = f.blurred === undefined ? "" : `  (${f.blurred} blur box${f.blurred === 1 ? "" : "es"} burned in)`;
  if (f.labels === undefined) return `${f.path}${blurred}`;
  const line = `${f.path}${blurred}  tiles (left to right, top to bottom): ${f.times.map(formatTime).join(" ")}`;
  return f.labels ? line : `${line}\n(labels not drawn: ffmpeg has no drawtext)`;
}

/**
 * Writes JPG files to `out`: a 3x3 overview grid, or one frame per time. The blur annotations
 * are burned in (as export and upload do), unless `raw`: what you see is what a share link shows.
 */
export async function readFrames(
  ex: Recording,
  videoPath: string,
  f: FramesOptions & { raw?: boolean },
  out: string,
): Promise<Out & { frames: Frame[] }> {
  checkFrames(f);
  checkVideo(videoPath);
  const d = ex.manifest.durationMs;
  const blurs = f.raw ? [] : ex.annotations.filter((a) => a.shape === "blur");
  let blur: BlurSpec | undefined;
  if (blurs.length > 0) {
    const frame = await videoSize(videoPath);
    if (!frame) throw new CliError(EXIT.usage, "Cannot read the video size, so the blur cannot be burned in. Use --raw for frames without blur.");
    blur = { blurs, frame };
  }
  const frames = f.at ? await framesAt(videoPath, d, f.at, out, blur) : [await overview(videoPath, d, out, blur)];
  return { frames, json: frames, text: frames.map(frameText).join("\n") };
}
