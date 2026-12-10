import { createHash, randomBytes } from "node:crypto";
import { closeSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRecording } from "@lookhere/format";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildHtml, extractFromHtml, writeHtmlFile } from "../src/html.js";
import { lookhere as runCli } from "./helpers.js";

const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));
const PLAYER_HTML = fileURLToPath(new URL("../dist/player.html", import.meta.url));
const BIG = 64 * 1024 * 1024;

/** The base64 video of an export file, read without JSON.parse of the whole file. */
function videoBase64(html: string): string {
  const marker = '"media":{"video":"';
  const start = html.indexOf(marker) + marker.length;
  return html.slice(start, html.indexOf('"', start));
}

describe("export streams the media into the file", () => {
  let home: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-stream-"));
  });

  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("writeHtmlFile output is byte-for-byte the same as buildHtml (video + audio, odd sizes)", async () => {
    const template = await readFile(PLAYER_HTML, "utf8");
    const ex = await readRecording(SAMPLE);
    ex.manifest.title = "Bug </script> <!-- $& $'  ";
    const video = join(SAMPLE, "video.mp4");
    const audio = join(home, "audio.mp4");
    await writeFile(audio, randomBytes(3 * 1024 * 1024 + 2)); // spans chunks, not a multiple of 3
    const media = { captions: "WEBVTT\n\n</script>", poster: "AAAA", blurred: true as const };
    const old = buildHtml(template, {
      recording: ex,
      media: { video: readFileSync(video).toString("base64"), audio: readFileSync(audio).toString("base64"), ...media },
    });
    const out = join(home, "streamed.lookhere.html");
    const bytes = writeHtmlFile(out, template, { recording: ex, media: { video: "", audio: "", ...media } }, { video, audio });
    const got = await readFile(out);
    expect(got.equals(Buffer.from(old))).toBe(true);
    expect(bytes).toBe(got.length);
  });

  it("writeHtmlFile with no media files equals buildHtml", async () => {
    const template = await readFile(PLAYER_HTML, "utf8");
    const payload = { recording: await readRecording(SAMPLE), media: { video: "" } };
    const out = join(home, "empty.lookhere.html");
    writeHtmlFile(out, template, payload, {});
    expect(await readFile(out, "utf8")).toBe(buildHtml(template, payload));
  });

  // Runs before the big CLI test, so the rss high-water mark is still low.
  it("writeHtmlFile memory does not grow by about the video size", async () => {
    const template = await readFile(PLAYER_HTML, "utf8");
    const video = join(home, "mem.mp4");
    // Write the file in chunks, so the test itself does not hold the whole video.
    const fd = openSync(video, "w");
    const chunk = randomBytes(1024 * 1024);
    for (let i = 0; i < BIG / chunk.length; i++) writeSync(fd, chunk);
    closeSync(fd);
    const payload = { recording: await readRecording(SAMPLE), media: { video: "" } };
    const out = join(home, "mem.lookhere.html");
    const before = process.memoryUsage().rss;
    writeHtmlFile(out, template, payload, { video });
    // The old in-memory build held the video buffer + its base64 + the HTML: about 3.5x the video.
    expect(process.memoryUsage().rss - before).toBeLessThan(BIG / 2);
    const empty = Buffer.byteLength(buildHtml(template, payload));
    expect(statSync(out).size).toBe(empty + 4 * Math.ceil(BIG / 3));
  }, 60_000);

  it(`a ${BIG / 1024 / 1024} MB video: export works, the embedded video decodes to the same bytes`, async () => {
    const dir = join(home, "big");
    await cp(SAMPLE, dir, { recursive: true });
    const video = randomBytes(BIG);
    const hash = createHash("sha256").update(video).digest("hex");
    await writeFile(join(dir, "video.mp4"), video);
    const file = join(home, "big.lookhere.html");
    const r = await runCli(home, ["export", dir, "--out", file]);
    expect(String(r.stderr)).toBe("");
    expect(r.exitCode).toBe(0);
    expect((JSON.parse(String(r.stdout)) as { bytes: number }).bytes).toBe(statSync(file).size);
    const html = await readFile(file, "utf8");
    const got = Buffer.from(videoBase64(html), "base64");
    expect(createHash("sha256").update(got).digest("hex")).toBe(hash);
    expect(extractFromHtml(html).recording).toEqual(await readRecording(dir));
  }, 120_000);
});
