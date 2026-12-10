import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findFfmpeg } from "@lookhere/recorder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectFrozen, parseFreezes } from "../src/narrate/freeze.js";

const run = promisify(execFile);
const FFMPEG = findFfmpeg();
const hasFfmpeg = FFMPEG.startsWith("/") ? existsSync(FFMPEG) : true;

const info = (t: number, n: number) =>
  `[Parsed_showinfo_1 @ 0xad8c29e00] n:${String(n).padStart(4)} pts:  ${t * 12800} pts_time:${t}       duration:    512 duration_time:0.04    fmt:yuvj420p s:1920x992 i:P iskey:1 type:I checksum:58C51ABE`;
const STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'video.mp4':
  Duration: 00:00:12.48, start: 0.000000, bitrate: 28 kb/s
[Parsed_showinfo_1 @ 0xad8c29e00] config in time_base: 1/12800, frame_rate: 25/1
${[0, 0.04, 0.08, 1.52, 4, 4.04, 5.5, 6.68, 10, 10.6].map(info).join("\n")}
frame=  10 fps=0.0 q=-0.0 Lsize=N/A time=00:00:10.60 bitrate=N/A speed= 140x
`;

describe("parseFreezes (mpdecimate kept frames)", () => {
  it("a gap of 1.5 s or more between kept frames is frozen; touching spans join; the last kept frame to the end too", () => {
    expect(parseFreezes(STDERR)).toEqual([
      { fromMs: 1520, toMs: 4000 },
      { fromMs: 6680, toMs: 10_000 },
      { fromMs: 10_600, toMs: 12_480 },
    ]);
  });
  it("gaps under 1.5 s are not frozen; no frames -> []", () => {
    expect(parseFreezes([0, 1, 2.4, 3.8].map(info).join("\n"), 4000)).toEqual([]);
    expect(parseFreezes("nothing here")).toEqual([]);
  });
  it("spans that touch at one kept frame join into one", () => {
    expect(parseFreezes([0, 2, 4].map(info).join("\n"), 4000)).toEqual([{ fromMs: 0, toMs: 4000 }]);
  });
  it("videoMs wins over the Duration line", () => {
    expect(parseFreezes(STDERR, 13_000).at(-1)).toEqual({ fromMs: 10_600, toMs: 13_000 });
  });
});

describe.skipIf(!hasFfmpeg)("detectFrozen (real ffmpeg)", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-freeze-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("finds the still part of a video: 1 s moving, 3 s still", async () => {
    const out = join(dir, "v.mp4");
    // testsrc moves for 1 s, then a solid color for 3 s.
    await run(FFMPEG, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=1",
      "-f", "lavfi", "-i", "color=c=blue:size=160x120:rate=10:duration=3",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", out,
    ]);
    const got = await detectFrozen(out);
    expect(got).toHaveLength(1);
    expect(got![0]!.fromMs).toBeGreaterThanOrEqual(900);
    expect(got![0]!.fromMs).toBeLessThanOrEqual(1200);
    expect(got![0]!.toMs).toBeGreaterThanOrEqual(3800);
  });

  it("a small moving box on a static background is not frozen", async () => {
    const out = join(dir, "box.mp4");
    // A 16 px box moves across a still white frame for 4 s.
    await run(FFMPEG, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "color=c=white:size=320x240:rate=25:duration=4",
      "-f", "lavfi", "-i", "color=c=red:size=16x16:rate=25",
      "-filter_complex", "[0:v][1:v]overlay=x='t*60':y=100:shortest=1", "-pix_fmt", "yuv420p", out,
    ]);
    expect(await detectFrozen(out)).toEqual([]);
  });

  it("the test sample (small changes on a big page) has no frozen part", async () => {
    expect(await detectFrozen(fileURLToPath(new URL("./sample/video.mp4", import.meta.url)))).toEqual([]);
  });

  it("a missing file gives undefined, not a throw", async () => {
    expect(await detectFrozen(join(dir, "none.mp4"))).toBeUndefined();
  });
});
