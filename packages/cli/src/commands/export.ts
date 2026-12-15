import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exportFileName, lookhereHome } from "@lookhere/format";
import type { Command } from "commander";
import { burnBlur, videoSize } from "../blur.js";
import { withAutoSkips } from "../core/write.js";
import { detectFrozen } from "../narrate/freeze.js";
import { CliError, EXIT, oneLine, print } from "../errors.js";
import { extractFromHtml, writeHtmlFile, type HtmlPayload, type MediaFiles } from "../html.js";
import { posterFrame, posterRange, posterTimeMs } from "../poster.js";
import { guardIdentity } from "../identity.js";
import { loadSource, type Source } from "../source.js";

/**
 * The single-file player, copied next to the bundled main.js at build time (build.mjs). Code in
 * a shared chunk (dist/chunks/) looks one folder up.
 */
const PLAYER_HTML = [new URL("./player.html", import.meta.url), new URL("../player.html", import.meta.url)]
  .map((u) => fileURLToPath(u))
  .find((p) => existsSync(p)) ?? fileURLToPath(new URL("./player.html", import.meta.url));

/** Exports a recording (folder, id or file) to one `.lookhere.html` at `out`. Returns the bytes written. */
export async function exportRecording(src: string, out: string, o: { allowIdentity?: boolean } = {}): Promise<number> {
  if (!existsSync(PLAYER_HTML)) {
    throw new CliError(EXIT.usage, `The player is missing (${PLAYER_HTML}). Rebuild the CLI with pnpm build.`);
  }
  const source = await loadSource(src);
  const tmp = mkdtempSync(join(tmpdir(), "lookhere-export-"));
  try {
    const { payload, files } = await payloadOf(source, src, tmp, { ...o, verb: "exported" });
    return writeHtmlFile(out, readFileSync(PLAYER_HTML, "utf8"), payload, files);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The poster (base64 JPEG), or undefined: no video, no real navigation, or ffmpeg failed. */
async function posterOf(src: Source, videoPath: string): Promise<string | undefined> {
  if (!existsSync(videoPath)) return undefined;
  const range = posterRange(src.recording, src.recording.manifest.durationMs);
  const at = range && (await posterTimeMs(videoPath, range));
  if (at === undefined) return undefined;
  return (await posterFrame(videoPath, at))?.toString("base64");
}

/**
 * The video to embed: the folder video, or a temp copy with the blur annotations burned in.
 * A `.lookhere.html` source that is already burned is not burned again.
 */
async function videoOf(src: Source, srcArg: string, tmp: string): Promise<{ path: string; blurred: boolean }> {
  const plain = { path: src.videoPath, blurred: false };
  if (src.readOnly && extractFromHtml(readFileSync(resolve(srcArg), "utf8")).media.blurred) {
    return { ...plain, blurred: true };
  }
  const blurs = src.recording.annotations.filter((a) => a.shape === "blur");
  if (blurs.length === 0 || !existsSync(src.videoPath)) return plain;
  const frame = await videoSize(src.videoPath);
  if (!frame) throw new CliError(EXIT.usage, "Cannot read the video size, so the blur cannot be burned in.");
  const out = join(tmp, "blurred.mp4");
  try {
    await burnBlur(src.videoPath, blurs, frame, out);
  } catch (err) {
    throw new CliError(EXIT.usage, `Cannot burn the blur into the video: ${oneLine(err)}`);
  }
  return { path: out, blurred: true };
}

/**
 * The recording with fresh auto skips (frozen parts of the video), agent skips kept. Only the
 * export gets them; the folder is not changed. No ffmpeg or no video: the skips as they are.
 */
async function withFrozen(src: Source): Promise<Source["recording"]> {
  if (!existsSync(src.videoPath)) return src.recording;
  const frozen = await detectFrozen(src.videoPath, src.recording.manifest.durationMs || undefined);
  return frozen ? { ...src.recording, skips: withAutoSkips(src.recording.skips ?? [], frozen) } : src.recording;
}

/**
 * The payload without the video and audio, and the files they come from: `writeHtmlFile`
 * streams them into the export, so a long recording is never in memory as a whole.
 */
export async function payloadOf(
  src: Source,
  srcArg: string,
  tmp: string,
  o: { allowIdentity?: boolean; home?: string; verb: string },
): Promise<{ payload: HtmlPayload; files: MediaFiles }> {
  const files = src.recording.manifest.files;
  const audioPath = src.dir && files.audio ? join(src.dir, files.audio) : undefined;
  const audio = audioPath && existsSync(audioPath) ? audioPath : undefined;
  const captionsPath = src.dir && files.captions ? join(src.dir, files.captions) : undefined;
  const captions = captionsPath && existsSync(captionsPath) ? readFileSync(captionsPath, "utf8") : undefined;
  guardIdentity(src.recording, captions, { home: o.home ?? lookhereHome(), allow: o.allowIdentity, verb: o.verb });
  const video = await videoOf(src, srcArg, tmp);
  const poster = await posterOf(src, video.path);
  return {
    payload: {
      recording: await withFrozen(src),
      media: {
        video: "",
        ...(audio !== undefined && { audio: "" }),
        ...(captions !== undefined && { captions }),
        ...(poster !== undefined && { poster }),
        ...(video.blurred && { blurred: true }),
      },
    },
    files: {
      ...(existsSync(video.path) && { video: video.path }),
      ...(audio !== undefined && { audio }),
    },
  };
}

export function exportCommand(program: Command): void {
  program
    .command("export <src>")
    .description(
      "Save a recording as one .lookhere.html file (player + data + video, opens offline). " +
        "Auto skips (parts where the screen does not change) are found with ffmpeg and go into the HTML only; the recording folder is not changed.",
    )
    .option("--out <path>", "Output file (default: ./<title>.lookhere.html)")
    .option("--html", "Export as one HTML file (default; the only format)")
    .option("--allow-identity", "Export even when your name or email is still in the text data (default: stop)")
    .action(async (src: string, o: { out?: string; allowIdentity?: boolean }) => {
      const path = resolve(o.out ?? exportFileName((await loadSource(src)).recording));
      const bytes = await exportRecording(src, path, { allowIdentity: o.allowIdentity });
      print(true, { path, bytes }, "");
    });
}
