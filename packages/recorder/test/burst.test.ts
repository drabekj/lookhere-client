import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { RecordingEvent } from "@lookhere/format";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRecording } from "../src/index.js";
import { launchChrome, type LaunchedChrome } from "./chrome.js";
import { startFixture, type Fixture } from "./fixture/server.js";

type NetworkEvent = Extract<RecordingEvent, { type: "network" }>;

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Times (s) of the video frames that differ from the frame before (ffmpeg mpdecimate). */
async function distinctFrameTimes(file: string): Promise<number[]> {
  const { stderr } = await run(
    "ffmpeg",
    ["-hide_banner", "-i", file, "-vf", "mpdecimate=hi=200:lo=100:frac=0.01:max=0,showinfo", "-f", "null", "-"],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return [...stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
}

// Guard: body reads, the sanitizer and identity hiding must not starve the screencast.
// Timing test: run it alone (`PERF=1 pnpm -F @lookhere/recorder exec vitest run test/burst.test.ts`).
// In the full parallel run the many Chromes starve each other and frames stop for 2-3 s anyway.
describe.skipIf(!process.env.PERF)("video during a network burst", () => {
  let chrome: LaunchedChrome;
  let fixture: Fixture;
  let home: string;
  let driver: Browser | undefined;

  beforeAll(async () => {
    [chrome, fixture, home] = await Promise.all([launchChrome(), startFixture(), mkdtemp(join(tmpdir(), "lookhere-burst-"))]);
  }, 45_000);

  afterAll(async () => {
    await driver?.close().catch(() => {});
    await chrome?.close();
    await fixture?.close();
    if (home) await rm(home, { recursive: true, force: true });
  });

  it("400 fetches with 20-200 KB JSON bodies (bodies on): no gap over 1 s between new frames", async () => {
    const rec = await startRecording({
      cdp: String(chrome.port),
      title: "Burst",
      url: `${fixture.url}/burst`,
      home,
      hideIdentity: ["Jane Doe", "jane.doe@example.com"],
    });
    driver = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    const page = driver.contexts()[0]!.pages()[0]!;
    await page.waitForFunction(() => "burst" in globalThis);
    await sleep(1000);
    expect(await page.evaluate(() => (globalThis as unknown as { burst(): Promise<number> }).burst())).toBe(400);
    await sleep(1000);
    await rec.stop();

    const events = (await readFile(join(rec.dir, "events.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as RecordingEvent);
    const blobs = events.filter((e): e is NetworkEvent => e.type === "network" && e.url.includes("/api/blob"));
    expect(blobs.length).toBe(400);
    expect(blobs.every((e) => e.resBody !== undefined)).toBe(true);
    const from = Math.min(...blobs.map((e) => e.t)) / 1000;
    const to = Math.max(...blobs.map((e) => e.t + (e.durationMs ?? 0))) / 1000;
    expect(to - from).toBeGreaterThan(3); // a real burst, not a cached blink

    const times = await distinctFrameTimes(join(rec.dir, "video.mp4"));
    const inBurst = [from, ...times.filter((t) => t > from && t < to), to];
    let maxGap = 0;
    for (let i = 1; i < inBurst.length; i++) maxGap = Math.max(maxGap, inBurst[i]! - inBurst[i - 1]!);
    expect(maxGap).toBeLessThan(1);
  }, 120_000);
});
