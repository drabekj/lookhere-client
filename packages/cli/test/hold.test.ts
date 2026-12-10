import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { findFfmpeg } from "@lookhere/recorder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseKept } from "../src/narrate/freeze.js";
import { holdVideo, keyTimes, retime, videoChanges, type Timed } from "../src/narrate/hold.js";
import { hasAudio, probeMs } from "../src/narrate/mix.js";

const run = promisify(execFile);
const FFMPEG = findFfmpeg();

/** Mean luma of each frame: the test video has a new brightness per frame, so this tells which source frame it is. */
async function lumas(path: string): Promise<number[]> {
  const { stderr } = await run(FFMPEG, ["-hide_banner", "-i", path, "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-f", "null", "-"], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...stderr.matchAll(/YAVG=([\d.]+)/g)].map((m) => Math.round(Number(m[1])));
}

describe("holdVideo", () => {
  let dir: string;
  let src: string;
  let srcAudio: string;
  let base: number[];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-hold-"));
    src = join(dir, "in.mp4");
    srcAudio = join(dir, "in-audio.mp4");
    // 50 frames at 25 fps (2 s), each frame 4 luma steps brighter than the one before.
    const ramp = "color=c=black:s=64x64:r=25:d=2,format=gray,geq=lum='N*4'";
    const enc = ["-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p"];
    await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", ramp, ...enc, src]);
    await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", ramp, "-f", "lavfi", "-i", "sine=duration=2", ...enc, "-c:a", "aac", "-shortest", srcAudio]);
    base = await lumas(src);
    expect(base).toHaveLength(50);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("puts copies of the frame before each hold, at exact frame boundaries; later frames move", async () => {
    const out = join(dir, "out.mp4");
    // Hold 1 at frame 10 (400 ms): 5 frames. Hold 2 at frame 40 (1600 ms): 3 frames.
    await holdVideo(src, out, [{ atMs: 400, addMs: 200 }, { atMs: 1600, addMs: 120 }]);
    const got = await lumas(out);
    const want = [...base.slice(0, 10), ...Array(5).fill(base[9]), ...base.slice(10, 40), ...Array(3).fill(base[39]), ...base.slice(40)];
    expect(got.map((v, i) => Math.abs(v - want[i]!) <= 1)).toEqual(want.map(() => true));
    expect(got).toHaveLength(58);
    expect(await probeMs(out)).toBe(2320);
  });

  it("key frames only where the raw video has them (moved by the holds)", async () => {
    const out = join(dir, "keys.mp4");
    await holdVideo(src, out, [{ atMs: 400, addMs: 200 }]);
    const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v", "-skip_frame", "nokey", "-show_entries", "frame=pts_time", "-of", "csv=p=0", out]);
    expect(stdout.trim().split("\n").map((l) => Math.round(parseFloat(l) * 1000))).toEqual([0]);
  });

  it("a hold at the video end repeats the last frame; a hold at 0 repeats the first", async () => {
    const out = join(dir, "end.mp4");
    await holdVideo(src, out, [{ atMs: 0, addMs: 80 }, { atMs: 2000, addMs: 400 }]);
    const got = await lumas(out);
    expect(got).toHaveLength(62);
    expect(got.slice(0, 3).every((v) => Math.abs(v - base[0]!) <= 1)).toBe(true);
    expect(got.slice(-11).every((v) => Math.abs(v - base[49]!) <= 1)).toBe(true);
  });

  it("keeps the audio track, with silence in the holds", async () => {
    const out = join(dir, "audio.mp4");
    await holdVideo(srcAudio, out, [{ atMs: 400, addMs: 1000 }]);
    expect(await hasAudio(out)).toBe(true);
    expect(await hasAudio(src)).toBe(false);
    const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=duration", "-of", "csv=p=0", out]);
    expect(Math.abs(Number(stdout.trim()) * 1000 - 3000)).toBeLessThanOrEqual(50);
    expect((await lumas(out)).length).toBe(75);
  });
});

describe("parseKept", () => {
  it("times of the kept frames, in ms", () => {
    const line = (t: number) => `[Parsed_showinfo_1 @ 0x1] n:   1 pts:  ${t * 12800} pts_time:${t}   duration: 512`;
    expect(parseKept([0, 0.04, 1.52].map(line).join("\n"))).toEqual([0, 40, 1520]);
  });
});

describe("videoChanges", () => {
  it("frames and moves join into animations; clicks, page loads, annotations and marks are new changes; blur and network are not", () => {
    const c = videoChanges({
      kept: [0, 40, 2000],
      events: [
        { t: 100, type: "action", kind: "move", selector: "" },
        { t: 200, type: "action", kind: "click", selector: "#a" },
        { t: 300, type: "navigation", kind: "load", url: "u", startT: 250 },
        { t: 350, type: "network", id: "1", method: "GET", url: "u", resourceType: "Fetch", reqHeaders: {}, resHeaders: {} },
      ],
      annotations: [
        { id: "a1", fromMs: 500, toMs: 900, shape: "box", rect: { x: 0, y: 0, w: 1, h: 1 }, author: "x" },
        { id: "a2", fromMs: 600, toMs: 900, shape: "blur", rect: { x: 0, y: 0, w: 1, h: 1 }, author: "x" },
      ],
      marks: [{ id: "m1", atMs: 700, label: "x", author: "x" }],
    });
    expect(c.frames).toEqual([0, 40, 100, 2000]);
    expect(c.points).toEqual([200, 250, 300, 500, 700]);
  });
});

describe("retime", () => {
  const data = (): Timed => ({
    events: [
      { t: 100, type: "console", text: "x", extra: "kept" },
      { t: 2000, type: "navigation", startT: 1900, url: "u" },
      { t: 2500, type: "action", kind: "scroll", durMs: 300, ticks: [0, 100] },
    ],
    marks: [{ id: "m1", atMs: 1000 }],
    annotations: [{ id: "a1", fromMs: 900, toMs: 1100 }],
    comments: [{ id: "c1", atMs: 3000 }, { id: "c2" }],
    skips: [{ id: "s1", fromMs: 500, toMs: 2500 }],
  });

  it("moves every time field; scroll durMs and ticks stay; unknown fields stay", () => {
    const d = retime(data(), (t) => (t >= 1000 ? t + 400 : t));
    expect(d.events).toEqual([
      { t: 100, type: "console", text: "x", extra: "kept" },
      { t: 2400, type: "navigation", startT: 2300, url: "u" },
      { t: 2900, type: "action", kind: "scroll", durMs: 300, ticks: [0, 100] },
    ]);
    expect(d.marks).toEqual([{ id: "m1", atMs: 1400 }]);
    expect(d.annotations).toEqual([{ id: "a1", fromMs: 900, toMs: 1500 }]);
    expect(d.comments).toEqual([{ id: "c1", atMs: 3400 }, { id: "c2" }]);
    expect(d.skips).toEqual([{ id: "s1", fromMs: 500, toMs: 2900 }]);
  });

  it("an annotation end can come from a list (undo of grown annotations)", () => {
    const d = retime(data(), (t) => t - 1, new Map([["a1", 1050]]));
    expect(d.annotations).toEqual([{ id: "a1", fromMs: 899, toMs: 1050 }]);
  });
});

describe("keyTimes", () => {
  it("the raw key frames moved by the holds, and 0", () => {
    expect(keyTimes([{ atMs: 3000, addMs: 2000 }, { atMs: 15000, addMs: 400 }], [0, 3000, 13_000, 16_000])).toEqual([0, 5000, 15_000, 18_400]);
    expect(keyTimes([{ atMs: 0, addMs: 400 }], [0, 10_000])).toEqual([0, 400, 10_400]);
  });
});
