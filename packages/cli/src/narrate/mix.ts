import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { findFfmpeg } from "@lookhere/recorder";
import { CliError, EXIT } from "../errors.js";
import type { Placed } from "./plan.js";

const run = promisify(execFile);

/** `ffprobe` next to the ffmpeg in use, else `ffprobe` on PATH. */
export function ffprobePath(): string {
  const ffmpeg = findFfmpeg();
  return ffmpeg.includes("/") ? join(dirname(ffmpeg), "ffprobe") : "ffprobe";
}

export function lastLine(err: unknown): string {
  const stderr = (err as { stderr?: string }).stderr?.trim().split("\n").pop();
  return stderr || (err as Error).message.split("\n")[0] || "";
}

/** Length of a media file in ms (container duration). */
export async function probeMs(path: string): Promise<number> {
  let stdout: string;
  try {
    ({ stdout } = await run(ffprobePath(), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]));
  } catch (err) {
    throw new CliError(EXIT.usage, `ffprobe failed: ${lastLine(err)}`);
  }
  const s = Number(stdout.trim());
  if (!Number.isFinite(s)) throw new CliError(EXIT.usage, `ffprobe gave no duration for ${path}.`);
  return Math.round(s * 1000);
}

/** True when the file has an audio stream. */
export async function hasAudio(path: string): Promise<boolean> {
  try {
    const { stdout } = await run(ffprobePath(), ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path]);
    return stdout.trim().length > 0;
  } catch (err) {
    throw new CliError(EXIT.usage, `ffprobe failed: ${lastLine(err)}`);
  }
}

/**
 * Mixes the clips (`files[i]` belongs to `placed[i]`) into one AAC track, mono 48 kHz, exactly
 * `videoMs` long: each clip sped up by its tempo and delayed to its start, then silence to the end.
 */
export async function mixClips(files: string[], placed: Placed[], videoMs: number, outPath: string): Promise<void> {
  const use = placed.map((p, i) => ({ p, file: files[i]! })).filter(({ p }) => p.endMs > p.startMs);
  const inputs = use.flatMap(({ file }) => ["-i", file]);
  const chains = use.map(
    ({ p }, i) => `[${i}:a]aformat=channel_layouts=mono,aresample=48000,atempo=${p.tempo},adelay=${p.startMs}:all=1[a${i}]`,
  );
  // asetpts: without it, atempo + amix + apad gives broken timestamps (a 20 ms file, ffmpeg 8).
  const sum = use.length
    ? `${use.map((_, i) => `[a${i}]`).join("")}amix=inputs=${use.length}:normalize=0,asetpts=N/SR/TB,apad[out]`
    : "anullsrc=r=48000:cl=mono[out]";
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    ...inputs,
    "-filter_complex", [...chains, sum].join(";"),
    "-map", "[out]",
    "-t", (videoMs / 1000).toFixed(3),
    "-ac", "1", "-ar", "48000", "-c:a", "aac", "-b:a", "96k",
    "-f", "mp4", outPath,
  ];
  try {
    await run(findFfmpeg(), args, { maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    throw new CliError(EXIT.usage, `ffmpeg failed: ${lastLine(err)}`);
  }
}
