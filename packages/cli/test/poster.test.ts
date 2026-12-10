import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Recording } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POSTER_WINDOW_MS, pickPoster, posterFrame, posterRange, posterTimeMs } from "../src/poster.js";

const run = promisify(execFile);

function ex(events: Recording["events"], marks: Recording["marks"] = []): Recording {
  return { events, marks, annotations: [], comments: [] } as unknown as Recording;
}

const nav = (t: number, url: string) => ({ t, type: "navigation", kind: "load", url }) as Recording["events"][number];

/** Mean gray (0-255) of a JPEG, via ffmpeg scale to 1x1. */
async function meanGray(jpg: Buffer): Promise<number> {
  const p = run(findFfmpeg(), ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], {
    encoding: "buffer",
  });
  p.child.stdin!.end(jpg);
  return (await p).stdout[0]!;
}

const flat = (v: number) => new Uint8Array(64).fill(v);
const pattern = (seed: number) => Uint8Array.from({ length: 64 }, (_, i) => ((i * 37 + seed * 101) % 2 ? 20 : 230));

describe("posterRange", () => {
  it("from the first http(s) navigation to +10 s, or to the first action/mark after it if later", () => {
    const events = [nav(0, "about:blank"), nav(558, "https://app.example.com/")];
    expect(posterRange(ex(events), 60_000)).toEqual({ fromMs: 558, toMs: 558 + POSTER_WINDOW_MS });
    const late = [...events, { t: 20_000, type: "action", kind: "scroll", selector: "#a" }] as Recording["events"];
    // A mark before the navigation (m1 at 450 in the DEMO-1 run) does not count.
    const marks = [{ id: "m", atMs: 450, label: "x", author: "a" }] as Recording["marks"];
    expect(posterRange(ex(late, marks), 60_000)).toEqual({ fromMs: 558, toMs: 20_000 });
  });

  it("stays inside the video", () => {
    const r = posterRange(ex([nav(800, "http://x/")]), 3000)!;
    expect(r.fromMs).toBe(800);
    expect(r.toMs).toBeLessThan(3000);
  });

  it("no http(s) navigation: undefined (frame 0 is the poster)", () => {
    expect(posterRange(ex([nav(0, "about:blank")]), 5000)).toBeUndefined();
    expect(posterRange(ex([]), 5000)).toBeUndefined();
  });
});

describe("pickPoster", () => {
  it("skips blank frames and a changing skeleton, takes the first settled content", () => {
    expect(pickPoster([flat(255), flat(255), pattern(1), pattern(2), pattern(3), pattern(3)])).toBe(4);
  });
  it("no settled frame: the first non-blank; all blank: the last; none: -1", () => {
    expect(pickPoster([flat(255), pattern(1), pattern(2)])).toBe(1);
    expect(pickPoster([flat(255), flat(250), flat(0)])).toBe(2);
    expect(pickPoster([])).toBe(-1);
  });
});

describe("posterTimeMs + posterFrame on a video", () => {
  let dir: string;
  let video: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-poster-"));
    video = join(dir, "video.mp4");
    // 0-2 s white (about:blank, then an unpainted SPA), 2-3 s moving (skeleton), 3-6 s still bars (the page).
    const src = (s: string) => ["-f", "lavfi", "-i", `${s}:s=320x240:r=25`];
    await run(findFfmpeg(), [
      "-hide_banner", "-loglevel", "error",
      ...src("color=white:d=2"), ...src("testsrc2=d=1"), ...src("smptebars=d=3"),
      "-filter_complex", "concat=n=3:v=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", video,
    ]);
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it("the poster is the first settled real frame, not the white start (fixed +1 s would be white)", async () => {
    const range = posterRange(ex([nav(0, "about:blank"), nav(500, "https://app.example.com/")]), 6000)!;
    const at = (await posterTimeMs(video, range))!;
    expect(at).toBeGreaterThanOrEqual(3000);
    expect(at).toBeLessThan(4000);
    const white = (await posterFrame(video, 1500))!;
    const poster = (await posterFrame(video, at))!;
    expect(poster.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(await meanGray(white)).toBeGreaterThan(250);
    expect(await meanGray(poster)).toBeLessThan(200);
  });

  it("missing video: undefined, no throw", async () => {
    expect(await posterTimeMs("/nope/video.mp4", { fromMs: 0, toMs: 1000 })).toBeUndefined();
    expect(await posterFrame("/nope/video.mp4", 100)).toBeUndefined();
  });
});
