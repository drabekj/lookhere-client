import { execFile } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { promisify } from "node:util";
import type { Annotation } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";

const run = promisify(execFile);

/** A clamped rect smaller than this (px) on either side is skipped. */
const MIN_SIDE = 4;
/** Largest boxblur radius (px). */
const MAX_RADIUS = 20;
const TIMEOUT_MS = 10 * 60_000;
/** Most boxes in one ffmpeg pass. More boxes run in more passes (one long filter graph fails or runs out of time). */
export const MAX_BOXES_PER_PASS = 32;
/** Boxes on the same rect with a gap up to this (ms) become one box (blur a bit longer, never shorter). */
const MERGE_GAP_MS = 500;

type Frame = { width: number; height: number };
type Box = { x: number; y: number; w: number; h: number; r: number; cr: number; fromMs: number; toMs: number };

const evenDown = (v: number) => 2 * Math.floor(v / 2);
const evenUp = (v: number) => 2 * Math.ceil(v / 2);

/**
 * The rect clamped to the frame and rounded out to even px (the blur covers at least the rect).
 * Undefined if the clamped rect is smaller than MIN_SIDE or the time range is empty.
 */
function boxOf(a: Annotation, frame: Frame): Box | undefined {
  if (a.toMs <= a.fromMs) return undefined;
  const x0 = Math.max(0, a.rect.x);
  const y0 = Math.max(0, a.rect.y);
  const x1 = Math.min(frame.width, a.rect.x + a.rect.w);
  const y1 = Math.min(frame.height, a.rect.y + a.rect.h);
  if (x1 - x0 < MIN_SIDE || y1 - y0 < MIN_SIDE) return undefined;
  const x = evenDown(x0);
  const y = evenDown(y0);
  const w = Math.min(evenDown(frame.width), evenUp(x1)) - x;
  const h = Math.min(evenDown(frame.height), evenUp(y1)) - y;
  if (w < MIN_SIDE || h < MIN_SIDE) return undefined;
  const r = Math.max(1, Math.min(MAX_RADIUS, Math.floor(Math.min(w, h) / 4)));
  // The chroma planes are half size (yuv420), and ffmpeg 7.x needs radius < half the plane side.
  const cr = Math.max(0, Math.min(r, Math.floor(Math.min(w, h) / 4) - 1));
  return { x, y, w, h, r, cr, fromMs: a.fromMs, toMs: a.toMs };
}

const contains = (o: Box, i: Box) => o.x <= i.x && o.y <= i.y && o.x + o.w >= i.x + i.w && o.y + o.h >= i.y + i.h;

/**
 * Fewer boxes, same or more blur: boxes on the same rect with overlapping or near time ranges
 * become one, and a box inside a bigger box that covers its whole time range is dropped.
 */
export function mergeBoxes(boxes: Box[]): Box[] {
  const byRect = new Map<string, Box[]>();
  for (const b of boxes) {
    const k = `${b.x},${b.y},${b.w},${b.h}`;
    byRect.set(k, [...(byRect.get(k) ?? []), b]);
  }
  const merged: Box[] = [];
  for (const list of byRect.values()) {
    list.sort((a, b) => a.fromMs - b.fromMs);
    let cur = { ...list[0]! };
    for (const b of list.slice(1)) {
      if (b.fromMs <= cur.toMs + MERGE_GAP_MS) cur.toMs = Math.max(cur.toMs, b.toMs);
      else {
        merged.push(cur);
        cur = { ...b };
      }
    }
    merged.push(cur);
  }
  return merged.filter(
    (b, i) => !merged.some((o, j) => j !== i && contains(o, b) && o.fromMs <= b.fromMs && o.toMs >= b.toMs && (o.w * o.h > b.w * b.h || j < i)),
  );
}

/** The blur boxes of the `shape: "blur"` annotations, clamped and merged. */
export function blurBoxes(blurs: Annotation[], frame: Frame): Box[] {
  return mergeBoxes(blurs.filter((a) => a.shape === "blur").flatMap((a) => boxOf(a, frame) ?? []));
}

const secs = (ms: number) => (ms / 1000).toFixed(3);

function filterOf(boxes: Box[]): string {
  const parts = [`[0:v]split=${boxes.length + 1}[base]${boxes.map((_, i) => `[s${i}]`).join("")}`];
  boxes.forEach((b, i) => parts.push(`[s${i}]crop=${b.w}:${b.h}:${b.x}:${b.y},boxblur=${b.r}:1:${b.cr}:1[b${i}]`));
  boxes.forEach((b, i) => {
    const input = i === 0 ? "[base]" : `[v${i - 1}]`;
    const output = i === boxes.length - 1 ? "[out]" : `[v${i}]`;
    parts.push(`${input}[b${i}]overlay=${b.x}:${b.y}:enable='between(t,${secs(b.fromMs)},${secs(b.toMs)})'${output}`);
  });
  return parts.join(";");
}

/**
 * The ffmpeg filter_complex that blurs each `shape: "blur"` annotation in its time range,
 * with the output label `[out]`. Undefined = nothing to blur.
 */
export function blurFilter(blurs: Annotation[], frame: Frame): string | undefined {
  return blurPasses(blurs, frame, Number.POSITIVE_INFINITY)[0];
}

/**
 * One filter_complex per ffmpeg pass, each with at most `perPass` boxes (output `[out]`).
 * Empty = nothing to blur.
 */
export function blurPasses(blurs: Annotation[], frame: Frame, perPass = MAX_BOXES_PER_PASS): string[] {
  const boxes = blurBoxes(blurs, frame);
  const passes: string[] = [];
  for (let i = 0; i < boxes.length; i += perPass) passes.push(filterOf(boxes.slice(i, i + perPass)));
  return passes;
}

/**
 * Writes `outPath`: `videoPath` with the blurs burned in, re-encoded with the recorder's
 * libx264 settings. If there is nothing to blur, the video is only re-encoded.
 * Many boxes run in more passes; the passes between write lossless temp files next to `outPath`.
 */
export async function burnBlur(videoPath: string, blurs: Annotation[], frame: Frame, outPath: string): Promise<void> {
  const passes = blurPasses(blurs, frame);
  const temps: string[] = [];
  try {
    let input = videoPath;
    for (let i = 0; i < Math.max(1, passes.length); i++) {
      const filter = passes[i];
      const last = i >= passes.length - 1;
      const out = last ? outPath : `${outPath}.pass${i}.mkv`;
      if (!last) temps.push(out);
      // prettier-ignore
      const args = [
        "-hide_banner", "-loglevel", "error", "-y", "-i", input,
        ...(filter ? ["-filter_complex", filter, "-map", "[out]"] : ["-map", "0:v"]),
        "-map", "0:a?", "-c:a", "copy",
        ...(last
          ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
          : ["-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p"]),
        out,
      ];
      await run(findFfmpeg(), args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
      input = out;
    }
  } finally {
    for (const t of temps) rmSync(t, { force: true });
  }
}

/** The frame size of the first video stream, or undefined (no file, no video, ffmpeg failed). */
export async function videoSize(videoPath: string): Promise<Frame | undefined> {
  if (!existsSync(videoPath)) return undefined;
  // `ffmpeg -i` with no output exits 1 and prints the stream info on stderr.
  const stderr = await run(findFfmpeg(), ["-hide_banner", "-i", videoPath], { timeout: 15_000 }).then(
    (r) => r.stderr,
    (err: { stderr?: string }) => err.stderr ?? "",
  );
  const m = /Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(stderr);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : undefined;
}
