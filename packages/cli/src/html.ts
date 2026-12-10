import { randomUUID } from "node:crypto";
import { closeSync, openSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { Recording } from "@lookhere/format";
import { z } from "zod";

/**
 * The data slot of a `.lookhere.html` export:
 * `<script id="lookhere-data" type="application/json">{"recording": …, "media": …}</script>`.
 * The writer (`buildHtml`) escapes `</script` as `<\/script`; JSON.parse reads `\/` as `/`.
 */
export const HtmlPayload = z.object({
  recording: Recording,
  media: z.object({
    /** base64 mp4. Empty = no video was recorded. */
    video: z.string(),
    /** base64 audio (mp4). */
    audio: z.string().optional(),
    /** WebVTT text. */
    captions: z.string().optional(),
    /** base64 JPEG: the first real frame (the recording often starts on a blank about:blank). */
    poster: z.string().optional(),
    /** True when blur annotations are burned into `video` (the player then draws no CSS blur). */
    blurred: z.boolean().optional(),
    /** Cloud viewer only (LookHere cloud): media by URL instead of base64. */
    videoUrl: z.string().optional(),
    audioUrl: z.string().optional(),
    posterUrl: z.string().optional(),
    captionsUrl: z.string().optional(),
  }),
});
export type HtmlPayload = z.infer<typeof HtmlPayload>;

/** `lookhere-data`, or `exhibit-data` in files exported before the rename to LookHere. */
const SLOT = /<script\b[^>]*\bid=["'](?:lookhere|exhibit)-data["'][^>]*>([\s\S]*?)<\/script\s*>/i;

/**
 * Reads the recording and its media from an exported HTML file. Throws if the slot is missing or bad.
 * Old `.exhibit.html` files (data key `exhibit`) load too: the data decides, not the file name.
 */
export function extractFromHtml(html: string): HtmlPayload {
  const m = SLOT.exec(html);
  if (!m) throw new Error("No lookhere-data script in the HTML file.");
  let json: unknown;
  try {
    json = JSON.parse(m[1]!);
  } catch (err) {
    throw new Error(`The lookhere-data script is not valid JSON: ${(err as Error).message}`);
  }
  if (json && typeof json === "object" && !("recording" in json) && "exhibit" in json) {
    const { exhibit, ...rest } = json as Record<string, unknown>;
    json = { ...rest, recording: exhibit };
  }
  return HtmlPayload.parse(json);
}

/** The empty slot in `player.html` (the single-file player build). */
export const EMPTY_SLOT = '<script id="lookhere-data" type="application/json">{}</script>';

/**
 * JSON that is safe inside a `<script>` element: no `</script` (escaped as `<\/script`),
 * no `<!--` or `<script` (together they change where the HTML parser ends the script), and
 * no raw U+2028/U+2029.
 * All are valid JSON escapes, so JSON.parse gives the same value.
 */
export function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/<\/(script)/gi, "<\\/$1")
    .replace(/<(!--|script)/gi, "\\u003c$1")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The export: `template` (player.html) with the payload in the data slot and the recording
 * title as the page title. Throws if the template does not have exactly one empty slot.
 */
export function buildHtml(template: string, payload: HtmlPayload): string {
  const parts = template.split(EMPTY_SLOT);
  if (parts.length !== 2) throw new Error(`player.html must have exactly one empty lookhere-data slot, found ${parts.length - 1}.`);
  const slot = `<script id="lookhere-data" type="application/json">${scriptSafeJson(payload)}</script>`;
  const title = escapeHtml(payload.recording.manifest.title || "LookHere");
  // Split and join, not String.replace: a payload with "$&" must stay as it is.
  const [head, tail] = parts as [string, string];
  return head.replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`) + slot + tail;
}

/** Media that `writeHtmlFile` reads from disk as base64: the path of each file. */
export type MediaFiles = { video?: string; audio?: string };

/**
 * Bytes read per step. A multiple of 3, so the base64 pieces join to the base64 of the whole file.
 * Small (a 64 KB base64 piece), so each piece is short-lived young-generation garbage: with big
 * pieces the old ones stay in memory until a full GC, and memory grows by about the file size.
 */
const CHUNK = 3 * 16 * 1024;

/** Writes the base64 of the file at `src` to `fd`, one chunk at a time. Returns the bytes written. */
function writeBase64(fd: number, src: string): number {
  const buf = Buffer.alloc(CHUNK);
  const inFd = openSync(src, "r");
  let written = 0;
  try {
    for (;;) {
      // Fill the whole chunk (a short read is not the end), so only the last piece has "=" padding.
      let n = 0;
      while (n < CHUNK) {
        const got = readSync(inFd, buf, n, CHUNK - n, null);
        if (got === 0) break;
        n += got;
      }
      if (n === 0) break;
      written += writeSync(fd, buf.subarray(0, n).toString("base64"));
      if (n < CHUNK) break;
    }
  } finally {
    closeSync(inFd);
  }
  return written;
}

/**
 * The same file as `buildHtml`, written to `path`, but `media.video` / `media.audio` come from
 * the files in `files` (base64, read in chunks): a long recording is never in memory as a whole.
 * The value in `payload.media` for a key in `files` is ignored (it only sets the key order).
 * Writes a temp file next to `path`, then renames it. Returns the size of the file.
 */
export function writeHtmlFile(path: string, template: string, payload: HtmlPayload, files: MediaFiles): number {
  const keys = (["video", "audio"] as const).filter((k) => files[k] !== undefined);
  const tokens = new Map(keys.map((k) => [k, `lookhere-media-${k}-${randomUUID()}`]));
  const media = { ...payload.media };
  for (const [k, token] of tokens) media[k] = token;
  // A token is plain ASCII, so it is in the JSON (and the HTML) as it is. Base64 also has no
  // character that JSON.stringify or scriptSafeJson changes, so the file goes in as raw base64.
  const html = buildHtml(template, { ...payload, media });
  const at = [...tokens]
    .map(([k, token]) => ({ file: files[k]!, token, index: html.indexOf(token) }))
    .sort((a, b) => a.index - b.index);
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w");
  let bytes = 0;
  try {
    let from = 0;
    for (const { file, token, index } of at) {
      bytes += writeSync(fd, html.slice(from, index));
      bytes += writeBase64(fd, file);
      from = index + token.length;
    }
    bytes += writeSync(fd, html.slice(from));
    closeSync(fd);
    renameSync(tmp, path);
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
    rmSync(tmp, { force: true });
    throw err;
  }
  return bytes;
}
