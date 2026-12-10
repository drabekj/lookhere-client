import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { lookhereHome, readRecording, recordingsDir, type Recording } from "@lookhere/format";
import { Recording as RecordingSchema } from "@lookhere/format";
import { cloudFetch, readCloud } from "./cloud.js";
import { CliError, EXIT, oneLine } from "./errors.js";
import { extractFromHtml } from "./html.js";

export type Source = {
  recording: Recording;
  /** `video.mp4` of the folder (may not exist), or a temp file for an HTML export. */
  videoPath: string;
  /** True for a `.lookhere.html` file (no folder to write to). */
  readOnly: boolean;
  /** The recording folder. Missing for a `.lookhere.html` file. */
  dir?: string;
};

const tempDirs: string[] = [];
let cleanupOn = false;

/** Removes the HTML temp folders on exit, and on Ctrl-C / SIGTERM (then exits 128 + signal). */
function trackTemp(dir: string): void {
  tempDirs.push(dir);
  if (cleanupOn) return;
  cleanupOn = true;
  const clean = () => {
    for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  };
  process.once("exit", clean);
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    process.once(sig, () => {
      clean();
      process.exit(code);
    });
  }
}

/** True for an http(s) URL (a LookHere share link). */
export function isUrl(src: string): boolean {
  return /^https?:\/\//i.test(src);
}

export type LoadOptions = {
  /** Share URL only: download the video too (for frames). Default: no video. */
  video?: boolean;
};

/**
 * `src` = a recording id (in `<home>/recordings/`), a recording folder, a `.lookhere.html` file,
 * or a share URL (`https://lookhere.dev/r/<id>`).
 */
export async function loadSource(src: string, o: LoadOptions = {}): Promise<Source> {
  if (isUrl(src)) return loadUrl(src, o);
  const path = resolve(src);
  if (/\.html?$/i.test(src)) {
    if (!isFile(path)) throw new CliError(EXIT.notFound, `File ${src} not found.`);
    return loadHtml(path, src);
  }
  const dir = isFile(join(path, "manifest.json")) ? path : join(recordingsDir(lookhereHome()), src);
  if (!isFile(join(dir, "manifest.json"))) {
    throw new CliError(EXIT.notFound, `Recording ${src} not found.`);
  }
  try {
    return { recording: await readRecording(dir), videoPath: join(dir, "video.mp4"), readOnly: false, dir };
  } catch (err) {
    throw new CliError(EXIT.usage, `Cannot read recording ${src}: ${oneLine(err)}`);
  }
}

function loadHtml(path: string, src: string): Source {
  let payload;
  try {
    payload = extractFromHtml(readFileSync(path, "utf8"));
  } catch (err) {
    throw new CliError(EXIT.usage, `Cannot read ${src}: ${oneLine(err)}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "lookhere-html-"));
  trackTemp(dir);
  const videoPath = join(dir, "video.mp4");
  const video = Buffer.from(payload.media.video, "base64");
  if (video.length > 0) writeFileSync(videoPath, video);
  return { recording: payload.recording, videoPath, readOnly: true };
}

function isFile(p: string): boolean {
  return existsSync(p) && statSync(p).isFile();
}

/** The JSON answer of a share URL (`Accept: application/json`), from the cloud viewer. */
type ShareData = { recording: unknown; media?: { video_url?: string } };

/**
 * A share link: GET with `Accept: application/json` gives the recording. The API key goes along
 * only to the API or share origin (org-only links need it). The video only with `o.video`.
 */
async function loadUrl(src: string, o: LoadOptions): Promise<Source> {
  const config = readCloud(lookhereHome());
  const res = await cloudFetch(src, config, { headers: { Accept: "application/json" } });
  let data: ShareData;
  try {
    data = (await res.json()) as ShareData;
  } catch {
    throw new CliError(EXIT.usage, `${src} is not a LookHere share link.`);
  }
  const parsed = RecordingSchema.safeParse(data.recording);
  if (!parsed.success) throw new CliError(EXIT.usage, `${src} has no valid recording data.`);
  const dir = mkdtempSync(join(tmpdir(), "lookhere-url-"));
  trackTemp(dir);
  const videoPath = join(dir, "video.mp4");
  const videoUrl = data.media?.video_url;
  if (o.video && videoUrl) {
    const v = await cloudFetch(new URL(videoUrl, src).toString(), config);
    writeFileSync(videoPath, Buffer.from(await v.arrayBuffer()));
  }
  return { recording: parsed.data, videoPath, readOnly: true };
}
