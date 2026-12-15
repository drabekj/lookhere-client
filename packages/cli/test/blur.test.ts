import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Annotation } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blurFilter, blurPasses, burnBlur, MAX_BOXES_PER_PASS, videoSize } from "../src/blur.js";

const run = promisify(execFile);
const FRAME = { width: 320, height: 240 };

function blur(rect: Annotation["rect"], fromMs = 1000, toMs = 2000): Annotation {
  return { id: "a1", fromMs, toMs, shape: "blur", rect, author: "test" };
}

describe("blurFilter", () => {
  it("one rect: split, crop, boxblur, overlay with enable", () => {
    expect(blurFilter([blur({ x: 10, y: 20, w: 100, h: 60 })], FRAME)).toBe(
      "[0:v]split=2[base][s0];[s0]crop=100:60:10:20,boxblur=15:1:14:1[b0];" +
        "[base][b0]overlay=10:20:enable='between(t,1.000,2.000)'[out]",
    );
  });

  it("no blurs, or only other shapes: undefined", () => {
    expect(blurFilter([], FRAME)).toBeUndefined();
    expect(blurFilter([{ ...blur({ x: 0, y: 0, w: 50, h: 50 }), shape: "box" }], FRAME)).toBeUndefined();
  });

  it("clamps a rect past the edge and rounds to even", () => {
    // x 301..351 -> 300..320; y -11..29 -> 0..30 (odd end rounded out).
    const f = blurFilter([blur({ x: 301, y: -11, w: 50, h: 40 })], FRAME);
    expect(f).toContain("crop=20:30:300:0,boxblur=5:1:4:1");
    expect(f).toContain("overlay=300:0:");
  });

  it("skips a 2x2 rect and a rect fully outside the frame", () => {
    expect(blurFilter([blur({ x: 10, y: 10, w: 2, h: 2 })], FRAME)).toBeUndefined();
    expect(blurFilter([blur({ x: 400, y: 10, w: 50, h: 50 })], FRAME)).toBeUndefined();
  });

  it("a 4x4 rect gets radius 1; a big rect radius 20", () => {
    expect(blurFilter([blur({ x: 10, y: 10, w: 4, h: 4 })], FRAME)).toContain("boxblur=1:1:0:1");
    expect(blurFilter([blur({ x: 0, y: 0, w: 300, h: 200 })], FRAME)).toContain("boxblur=20:1:20:1");
  });

  it("two rects are chained", () => {
    const f = blurFilter([blur({ x: 0, y: 0, w: 40, h: 40 }), blur({ x: 100, y: 100, w: 40, h: 40 }, 0, 500)], FRAME);
    expect(f).toBe(
      "[0:v]split=3[base][s0][s1];" +
        "[s0]crop=40:40:0:0,boxblur=10:1:9:1[b0];[s1]crop=40:40:100:100,boxblur=10:1:9:1[b1];" +
        "[base][b0]overlay=0:0:enable='between(t,1.000,2.000)'[v0];" +
        "[v0][b1]overlay=100:100:enable='between(t,0.000,0.500)'[out]",
    );
  });
});

describe("merge and passes (many blurs)", () => {
  /** 250 blurs like an agent writes them: one per second step on 5 rects, plus 50 different rects. */
  function many(): Annotation[] {
    const rects = [0, 1, 2, 3, 4].map((i) => ({ x: 10 + i * 60, y: 10, w: 40, h: 40 }));
    const steps = Array.from({ length: 200 }, (_, i) => blur(rects[i % 5]!, Math.floor(i / 5) * 100, Math.floor(i / 5) * 100 + 150));
    const others = Array.from({ length: 50 }, (_, i) => blur({ x: (i * 6) % 280, y: 80 + (i % 10) * 14, w: 30 + (i % 3) * 2, h: 10 }, i * 10, i * 10 + 50));
    return [...steps, ...others];
  }

  it("same rect with overlapping or near times: one box over the whole time", () => {
    const r = { x: 0, y: 0, w: 40, h: 40 };
    const f = blurFilter([blur(r, 0, 1000), blur(r, 1200, 2000), blur(r, 5000, 6000)], FRAME)!;
    expect(f.match(/boxblur=/g)).toHaveLength(2);
    expect(f).toContain("between(t,0.000,2.000)");
    expect(f).toContain("between(t,5.000,6.000)");
  });

  it("a box inside a bigger box over the same time is dropped", () => {
    const f = blurFilter([blur({ x: 10, y: 10, w: 20, h: 20 }, 1000, 1500), blur({ x: 0, y: 0, w: 100, h: 100 }, 0, 2000)], FRAME)!;
    expect(f.match(/boxblur=/g)).toHaveLength(1);
    expect(f).toContain("crop=100:100:0:0");
  });

  it("250 blurs: merged, and no pass has more than MAX_BOXES_PER_PASS boxes", () => {
    const passes = blurPasses(many(), FRAME);
    const counts = passes.map((p) => p.match(/boxblur=/g)!.length);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(55); // 5 merged rects + 50 others
    expect(passes.length).toBe(2);
    for (const c of counts) expect(c).toBeLessThanOrEqual(MAX_BOXES_PER_PASS);
    for (const p of passes) expect(p.endsWith("[out]")).toBe(true);
  });

  it("250 blurs burn in (real ffmpeg, more passes), temp files removed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lookhere-blur-many-"));
    try {
      const src = join(dir, "src.mp4");
      const out = join(dir, "out.mp4");
      // prettier-ignore
      await run(findFfmpeg(), [
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=4",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", src,
      ]);
      await burnBlur(src, many(), FRAME, out);
      expect(await videoSize(out)).toEqual(FRAME);
      const { readdir } = await import("node:fs/promises");
      expect((await readdir(dir)).sort()).toEqual(["out.mp4", "src.mp4"]); // no pass files left
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("burnBlur (real ffmpeg)", () => {
  let dir: string;
  let src: string;
  let out: string;
  const rect = { x: 80, y: 60, w: 120, h: 80 };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-blur-"));
    src = join(dir, "src.mp4");
    out = join(dir, "out.mp4");
    // prettier-ignore
    await run(findFfmpeg(), [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=3",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", src,
    ]);
    await burnBlur(src, [blur(rect, 1000, 2000)], FRAME, out);
  }, 60_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function gray(path: string, atS: number): Promise<Buffer> {
    // prettier-ignore
    const { stdout } = await run(findFfmpeg(), [
      "-hide_banner", "-loglevel", "error", "-ss", atS.toFixed(3), "-i", path,
      "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1",
    ], { encoding: "buffer", maxBuffer: 16 * 1024 * 1024 });
    expect(stdout.length).toBe(FRAME.width * FRAME.height);
    return stdout;
  }

  /** Mean abs diff inside (or outside) the rect, with a 4 px margin so edges do not count. */
  function meanDiff(a: Buffer, b: Buffer, inside: boolean): number {
    let sum = 0;
    let n = 0;
    for (let y = 0; y < FRAME.height; y++) {
      for (let x = 0; x < FRAME.width; x++) {
        const inRect = x >= rect.x + 4 && x < rect.x + rect.w - 4 && y >= rect.y + 4 && y < rect.y + rect.h - 4;
        const outRect = x < rect.x - 4 || x >= rect.x + rect.w + 4 || y < rect.y - 4 || y >= rect.y + rect.h + 4;
        if (inside ? !inRect : !outRect) continue;
        const i = y * FRAME.width + x;
        sum += Math.abs(a[i]! - b[i]!);
        n++;
      }
    }
    return sum / n;
  }

  it("keeps the frame size", async () => {
    expect(await videoSize(out)).toEqual(FRAME);
  });

  it("in the time range: the rect changes a lot, the rest stays", async () => {
    const [a, b] = await Promise.all([gray(src, 1.5), gray(out, 1.5)]);
    expect(meanDiff(a, b, true)).toBeGreaterThan(10);
    expect(meanDiff(a, b, false)).toBeLessThan(3);
  });

  it("outside the time range: the rect stays", async () => {
    for (const t of [0.5, 2.5]) {
      const [a, b] = await Promise.all([gray(src, t), gray(out, t)]);
      expect(meanDiff(a, b, true)).toBeLessThan(3);
    }
  });

  it("odd, tiny and partly outside rects: ffmpeg still works", async () => {
    const odd = join(dir, "odd.mp4");
    const blurs = [blur({ x: 301.5, y: 233, w: 77, h: 41 }), blur({ x: 7, y: 9, w: 5, h: 5 }), blur({ x: -20, y: -3, w: 31, h: 2 })];
    await burnBlur(src, blurs, FRAME, odd);
    expect(await videoSize(odd)).toEqual(FRAME);
  }, 60_000);

  it("videoSize of a missing file: undefined", async () => {
    expect(await videoSize(join(dir, "nope.mp4"))).toBeUndefined();
  });
});
