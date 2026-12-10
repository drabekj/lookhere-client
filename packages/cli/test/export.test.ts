import { cp, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRecording } from "@lookhere/format";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildHtml, extractFromHtml } from "../src/html.js";
import { lookhere as runCli } from "./helpers.js";

const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));
const PLAYER_HTML = fileURLToPath(new URL("../dist/player.html", import.meta.url));

async function lookhere(home: string, args: string[], cwd?: string) {
  const r = await runCli(home, args, cwd ? { cwd } : {});
  return { exitCode: r.exitCode, stdout: String(r.stdout), stderr: String(r.stderr) };
}

describe("lookhere export", () => {
  let home: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-export-"));
  });

  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("export sample: the html file exists, size < video size * 1.4 + 2 MB", async () => {
    const r = await lookhere(home, ["export", SAMPLE], home);
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout) as { path: string; bytes: number };
    expect(out.path).toBe(join(await realpath(home), "load-fails-with-500.lookhere.html"));
    expect(existsSync(out.path)).toBe(true);
    const size = (await stat(out.path)).size;
    expect(out.bytes).toBe(size);
    const video = (await stat(join(SAMPLE, "video.mp4"))).size;
    expect(size).toBeLessThan(video * 1.4 + 2 * 1024 * 1024);
  });

  it("extractFromHtml(export) deep-equals the source recording", async () => {
    const file = join(home, "x.lookhere.html");
    const r = await lookhere(home, ["export", SAMPLE, "--html", "--out", file]);
    expect(r.exitCode).toBe(0);
    expect((JSON.parse(r.stdout) as { path: string }).path).toBe(file);
    const got = extractFromHtml(await readFile(file, "utf8"));
    // The export adds auto skips (frozen video); the rest is the source as it is.
    const { skips, ...rest } = got.recording;
    const { skips: _none, ...source } = await readRecording(SAMPLE);
    expect(rest).toEqual(source);
    expect(skips!.every((k) => k.source === "auto")).toBe(true);
    expect(got.media.video).toBe((await readFile(join(SAMPLE, "video.mp4"))).toString("base64"));
  });

  it("media.poster is a JPEG of the first real frame (after the first http(s) navigation)", async () => {
    const got = extractFromHtml(await readFile(join(home, "x.lookhere.html"), "utf8"));
    const poster = Buffer.from(got.media.poster ?? "", "base64");
    expect(poster.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("the export is self-contained: player, one data slot, the title, no external URL", async () => {
    const html = await readFile(join(home, "x.lookhere.html"), "utf8");
    expect(html.match(/id="lookhere-data"/g)).toHaveLength(1);
    expect(html).toContain("<title>Load fails with 500</title>");
    expect(html).not.toMatch(/(src|href)="\/(?!\/)/);
    expect(html).not.toMatch(/url\(\/(?!\/)/);
    expect(html).not.toMatch(/<link[^>]+rel="stylesheet"/);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).toMatch(/url\(data:font\/woff2;base64,/);
    // A production React build (a dev build would be ~2x larger).
    expect(html).not.toContain("Note that hoisting <style> tags"); // a React dev warning
  });

  it('a title or console text containing "</script>" stays inside the data slot', async () => {
    const dir = join(home, "nasty");
    await cp(SAMPLE, dir, { recursive: true });
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as { title: string };
    manifest.title = "Bug </script><script>alert(1)</script> <!-- x   $& $'";
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    const line = JSON.stringify({ t: 5, type: "console", level: "log", text: "</SCRIPT><b>x</b> <!--<script> \u2028\u2029" });
    await writeFile(join(dir, "events.jsonl"), `${line}\n${await readFile(join(dir, "events.jsonl"), "utf8")}`);
    const file = join(home, "nasty.lookhere.html");
    const r = await lookhere(home, ["export", dir, "--out", file]);
    expect(r.exitCode).toBe(0);
    const html = await readFile(file, "utf8");
    const slot = html.slice(html.indexOf('id="lookhere-data"'));
    const body = slot.slice(slot.indexOf(">") + 1, slot.search(/<\/script/i));
    expect(body).not.toMatch(/<!--|<script|[\u2028\u2029]/i);
    expect({ ...extractFromHtml(html).recording, skips: [] }).toEqual({ ...(await readRecording(dir)), skips: [] });
    // The page title is escaped as HTML text.
    expect(html).toContain("<title>Bug &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt; &lt;!-- x");
  });

  it("no video: media.video is empty", async () => {
    const dir = join(home, "novideo");
    await cp(SAMPLE, dir, { recursive: true });
    await rm(join(dir, "video.mp4"));
    const file = join(home, "novideo.lookhere.html");
    expect((await lookhere(home, ["export", dir, "--out", file])).exitCode).toBe(0);
    const media = extractFromHtml(await readFile(file, "utf8")).media;
    expect(media.video).toBe("");
    expect(media.poster).toBeUndefined();
  });

  it("no blur annotations: media.blurred is not set", async () => {
    const media = extractFromHtml(await readFile(join(home, "x.lookhere.html"), "utf8")).media;
    expect(media.blurred).toBeUndefined();
  });

  it("blur annotation: the video is burned, media.blurred, the folder video is not changed", async () => {
    const dir = join(home, "blurred");
    await cp(SAMPLE, dir, { recursive: true });
    const before = await readFile(join(dir, "video.mp4"));
    const a = { id: "a1", fromMs: 0, toMs: 4000, shape: "blur", rect: { x: 0, y: 0, w: 960, h: 500 }, author: "t" };
    await writeFile(join(dir, "annotations.json"), JSON.stringify([a]));
    const file = join(home, "blurred.lookhere.html");
    const r = await lookhere(home, ["export", dir, "--out", file]);
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    const got = extractFromHtml(await readFile(file, "utf8"));
    expect(got.media.blurred).toBe(true);
    expect(got.media.video.length).toBeGreaterThan(0);
    expect(got.media.video).not.toBe(before.toString("base64"));
    expect(Buffer.from(got.media.poster ?? "", "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect((await readFile(join(dir, "video.mp4"))).equals(before)).toBe(true);
    expect(got.recording.annotations).toHaveLength(1);

    // Export of that export: no second burn, same video, still blurred.
    const again = join(home, "blurred2.lookhere.html");
    expect((await lookhere(home, ["export", file, "--out", again])).exitCode).toBe(0);
    const got2 = extractFromHtml(await readFile(again, "utf8"));
    expect(got2.media.blurred).toBe(true);
    expect(got2.media.video).toBe(got.media.video);
  }, 120_000);

  it("not found: exit 3", async () => {
    const r = await lookhere(home, ["export", "ex_nope"]);
    expect(r.exitCode).toBe(3);
  });

  it("buildHtml needs exactly one data slot in the template", async () => {
    const ex = await readRecording(SAMPLE);
    const payload = { recording: ex, media: { video: "" } };
    expect(() => buildHtml("<html></html>", payload)).toThrow(/slot/);
    const template = await readFile(PLAYER_HTML, "utf8");
    expect(extractFromHtml(buildHtml(template, payload)).recording).toEqual(ex);
  });
});
