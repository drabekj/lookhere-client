import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { readRecording } from "@lookhere/format";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRecording } from "../src/index.js";
import { launchChrome, type LaunchedChrome } from "./chrome.js";
import { startFixture, type Fixture } from "./fixture/server.js";

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** RGB of one pixel (x, y even) of the video frame at `ms` (accurate seek, raw rgb24, no extra deps). */
async function pixel(file: string, ms: number, x: number, y: number): Promise<[number, number, number]> {
  const { stdout } = await run(
    "ffmpeg",
    ["-v", "error", "-ss", (ms / 1000).toFixed(3), "-i", file, "-frames:v", "1", "-vf", `crop=2:2:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { encoding: "buffer" },
  );
  // 2x2 (yuv420p cannot crop to 1x1); the first pixel is enough.
  expect(stdout.length, `ffmpeg gave ${stdout.length} bytes at ${ms} ms`).toBe(12);
  return [stdout[0]!, stdout[1]!, stdout[2]!];
}

const isRed = ([r, g, b]: number[]) => r! > 200 && g! < 60 && b! < 60;
const isBlue = ([r, g, b]: number[]) => r! < 60 && g! < 60 && b! > 200;

describe("event time vs video time", () => {
  let chrome: LaunchedChrome;
  let fixture: Fixture;
  let home: string;

  beforeAll(async () => {
    [chrome, fixture, home] = await Promise.all([launchChrome(), startFixture(), mkdtemp(join(tmpdir(), "lookhere-sync-"))]);
  }, 45_000); // > launchChrome 30 s timeout, so it cleans up a stuck start

  afterAll(async () => {
    await chrome?.close();
    await fixture?.close();
    if (home) await rm(home, { recursive: true, force: true });
  });

  it("the frame at a console event's t shows what the page showed then (about 1-2 frames)", async () => {
    const rec = await startRecording({ cdp: String(chrome.port), title: "Sync", url: `${fixture.url}/flash`, home });
    await sleep(3000);
    const res = await rec.stop();
    expect(res.incomplete).toBe(false);
    const ex = await readRecording(rec.dir);
    const flash = ex.events.find((e) => e.type === "console" && e.text === "flash red");
    expect(flash, "no 'flash red' console event").toBeDefined();
    const t = flash!.t;
    const video = join(rec.dir, "video.mp4");
    const { width, height } = ex.manifest.env.viewport;
    const even = (n: number) => n - (n % 2);
    const [x, y] = [even(Math.floor(width / 2)), even(Math.floor(height * 0.75))];
    const before = await pixel(video, t - 300, x, y);
    const after = await pixel(video, t + 120, x, y);
    expect(isBlue(before), `t=${t}: frame at t-300 ms is rgb(${before}), want blue`).toBe(true);
    expect(isRed(after), `t=${t}: frame at t+120 ms is rgb(${after}), want red`).toBe(true);
  }, 60_000);
});
