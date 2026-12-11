import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Clock } from "../src/capture/clock.js";
import { frameMap, startVideo } from "../src/capture/video.js";
import { launchChrome, type LaunchedChrome } from "./chrome.js";
import { startFixture, type Fixture } from "./fixture/server.js";

const run = promisify(execFile);

type Probe = {
  codec: string;
  width: number;
  height: number;
  durationS: number;
};

async function probe(file: string): Promise<Probe> {
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=codec_name,width,height:format=duration",
    "-of",
    "json",
    file,
  ]);
  const j = JSON.parse(stdout) as {
    streams: { codec_name: string; width: number; height: number }[];
    format: { duration: string };
  };
  const s = j.streams[0]!;
  return {
    codec: s.codec_name,
    width: s.width,
    height: s.height,
    durationS: Number(j.format.duration),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const even = (n: number) => n - (n % 2);

describe("video", () => {
  let chrome: LaunchedChrome;
  let fixture: Fixture;
  let browser: Browser;
  let dir: string;
  let page: Page | undefined;

  beforeAll(async () => {
    [chrome, fixture, dir] = await Promise.all([
      launchChrome(),
      startFixture(),
      mkdtemp(join(tmpdir(), "lookhere-video-")),
    ]);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
  }, 45_000); // > launchChrome 30 s timeout, so it cleans up a stuck start

  afterAll(async () => {
    await browser?.close().catch(() => {});
    await chrome?.close();
    await fixture?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  afterEach(async () => {
    await page?.close().catch(() => {});
    page = undefined;
  });

  async function open(path: string): Promise<{ page: Page; cdp: CDPSession; clock: Clock }> {
    const context = browser.contexts()[0]!;
    page = await context.newPage();
    await page.goto(fixture.url + path);
    const cdp = await context.newCDPSession(page);
    const clock = new Clock();
    clock.start();
    return { page, cdp, clock };
  }

  it("records the fixture for 3 s with a click at 1 s: h264, duration 3.0 +- 0.3 s", async () => {
    const { page, cdp, clock } = await open("/");
    const out = join(dir, "click.mp4");
    const video = await startVideo(cdp, clock, out);
    await sleep(1000);
    await page.click("#load");
    await sleep(Math.max(0, 3000 - clock.now()));
    const res = await video.stop();
    const p = await probe(out);
    expect(p.codec).toBe("h264");
    expect(Math.abs(p.durationS - 3)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(res.durationMs - 3000)).toBeLessThanOrEqual(300);
  }, 20_000);

  it("static page for 5 s (no repaint): duration >= 4.7 s (last frame is held)", async () => {
    const { cdp, clock } = await open("/");
    const out = join(dir, "static.mp4");
    let frames = 0;
    cdp.on("Page.screencastFrame", () => frames++);
    const video = await startVideo(cdp, clock, out);
    await sleep(5000);
    const res = await video.stop();
    const p = await probe(out);
    expect(frames).toBeLessThan(10); // the page really is static
    expect(p.durationS).toBeGreaterThanOrEqual(4.7);
    expect(res.durationMs).toBeGreaterThanOrEqual(4700);
  }, 20_000);

  it("30 s recording of a moving 1920x1080 page is < 5 MB", async () => {
    const { cdp, clock } = await open("/motion");
    const out = join(dir, "long.mp4");
    const video = await startVideo(cdp, clock, out);
    await sleep(30_000);
    const res = await video.stop();
    const { size } = await stat(out);
    const p = await probe(out);
    expect(Math.abs(p.durationS - 30)).toBeLessThanOrEqual(0.5);
    expect(size).toBeLessThan(5 * 1024 * 1024);
    expect(res.width * res.height).toBeGreaterThan(1280 * 720); // realistic size, not a tiny frame
  }, 60_000);

  it("stop() returns width/height equal to the first frame size (forced even)", async () => {
    const { cdp, clock } = await open("/");
    // Odd viewport, so the even rule is tested too.
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 801,
      height: 601,
      deviceScaleFactor: 1,
      mobile: false,
    });
    let first: string | undefined;
    cdp.on("Page.screencastFrame", (f) => (first ??= f.data));
    const out = join(dir, "size.mp4");
    const video = await startVideo(cdp, clock, out);
    await sleep(1000);
    const res = await video.stop();

    expect(first).toBeDefined();
    const jpg = join(dir, "first.jpg");
    await writeFile(jpg, Buffer.from(first!, "base64"));
    const f = await probe(jpg);
    expect(f.width % 2 === 1 || f.height % 2 === 1).toBe(true);
    expect(res.width).toBe(even(f.width));
    expect(res.height).toBe(even(f.height));

    const p = await probe(out);
    expect(p.width).toBe(res.width);
    expect(p.height).toBe(res.height);
  }, 20_000);

  it("stop() still writes the file when the CDP session is gone", async () => {
    const { cdp, clock } = await open("/");
    const out = join(dir, "detached.mp4");
    const video = await startVideo(cdp, clock, out);
    await sleep(1000);
    await cdp.detach();
    await sleep(500);
    const res = await video.stop();
    const p = await probe(out);
    expect(p.codec).toBe("h264");
    expect(p.durationS).toBeGreaterThanOrEqual(1.2);
    expect(res.durationMs).toBeGreaterThanOrEqual(1200);
  }, 20_000);

  it("fails with a clear error when ffmpeg is missing", async () => {
    const { cdp, clock } = await open("/");
    const video = await startVideo(cdp, clock, join(dir, "noffmpeg.mp4"), {
      ffmpegPath: join(dir, "no-such-ffmpeg"),
    });
    await sleep(300);
    await expect(video.stop()).rejects.toThrow(/ffmpeg not found/);
  }, 20_000);

  it("kill() ends a stuck ffmpeg: stop() rejects soon, the process is gone", async () => {
    const { cdp, clock } = await open("/");
    // A fake ffmpeg that never reads stdin and never exits (like a stuck encoder).
    const fake = join(dir, "stuck-ffmpeg.sh");
    const pidFile = join(dir, "stuck-ffmpeg.pid");
    await writeFile(fake, `#!/bin/sh\necho $$ > ${JSON.stringify(pidFile)}\nexec sleep 60\n`);
    await chmod(fake, 0o755);
    const video = await startVideo(cdp, clock, join(dir, "stuck.mp4"), { ffmpegPath: fake });
    // The encoder starts on the first frame; wait until the fake runs (slow under load).
    await expect.poll(() => existsSync(pidFile), { timeout: 10_000 }).toBe(true);
    const stopped = video.stop();
    const settled = stopped.then(() => "resolved", () => "rejected");
    await sleep(300);
    expect(await Promise.race([settled, sleep(100).then(() => "pending")])).toBe("pending");
    video.kill();
    await expect(stopped).rejects.toThrow(/ffmpeg was killed/);
    const pid = Number((await readFile(pidFile, "utf8")).trim());
    expect(() => process.kill(pid, 0)).toThrow();
  }, 20_000);

  it("includes ffmpeg stderr in the error on a non-zero exit", async () => {
    const { cdp, clock } = await open("/");
    // A directory that does not exist: ffmpeg cannot open the output file.
    const video = await startVideo(cdp, clock, join(dir, "missing-dir", "x.mp4"));
    await sleep(300);
    await expect(video.stop()).rejects.toThrow(/ffmpeg exited with code \d+[\s\S]*missing-dir/);
  }, 20_000);
});

describe("frameMap (CSS px -> video px, same fit as the Encoder filter)", () => {
  it("same size as the video: scale CSS -> frame, no offset", () => {
    expect(frameMap({ width: 1440, height: 812 }, { width: 1440, height: 812 }, { width: 1440, height: 812 })).toEqual({
      size: { width: 1440, height: 812 },
      scale: { x: 1, y: 1 },
    });
  });

  it("Grafana case: video 1440x812, page then 1440x900 -> drawn 1298x812, bars of 70 px", () => {
    const m = frameMap({ width: 1440, height: 812 }, { width: 1440, height: 900 }, { width: 1440, height: 900 });
    expect(m.offset).toEqual({ x: 70, y: 0 });
    expect(m.scale.x).toBeCloseTo(1298 / 1440, 6);
    expect(m.scale.y).toBeCloseTo(812 / 900, 6);
  });

  it("wider page: bars top and bottom; HiDPI frame size does not change the CSS scale", () => {
    const m = frameMap({ width: 800, height: 600 }, { width: 2000, height: 1000 }, { width: 1000, height: 500 });
    expect(m.offset).toEqual({ x: 0, y: 100 });
    expect(m.scale).toEqual({ x: 0.8, y: 0.8 });
  });
});
