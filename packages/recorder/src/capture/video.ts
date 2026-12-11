import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { envVar } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import type { FrameMap } from "../annotate.js";
import type { Clock } from "./clock.js";
import { withTimeout } from "./timeout.js";

export type VideoOptions = {
  maxWidth?: number;
  maxHeight?: number;
  /** JPEG quality of the screencast frames, 0-100. */
  quality?: number;
  /** ffmpeg binary. Default: `$LOOKHERE_FFMPEG`, then `ffmpeg` on PATH, then Homebrew paths. */
  ffmpegPath?: string;
  /** Called once, when the encoder starts: output size and the CSS size of the first frame. */
  onFirstFrame?: (f: FirstFrame) => void;
  /**
   * Called with the first frame (after `onFirstFrame`) and each time the frame size or the CSS
   * size changes later (the page viewport changed): how CSS px map to video px from now on.
   */
  onFrameMap?: (m: FrameMap, css: { width: number; height: number }) => void;
};

/** `width`/`height`: video px (the output size). `cssWidth`/`cssHeight`: page CSS px, if Chrome sent them. */
export type FirstFrame = { width: number; height: number; cssWidth?: number; cssHeight?: number };

export type VideoResult = { durationMs: number; width: number; height: number };
export type Video = {
  stop(): Promise<VideoResult>;
  /** SIGKILLs ffmpeg (a `stop()` that hit its deadline). A pending `stop()` then rejects. */
  kill(): void;
};

/** The `Page.screencastFrame` fields we use (playwright-core does not export `Protocol`). */
type ScreencastFrame = {
  data: string;
  sessionId: number;
  metadata: { timestamp?: number; deviceWidth?: number; deviceHeight?: number };
};

const FPS = 25;
const FRAME_MS = 1000 / FPS;
const STDERR_MAX = 64 * 1024;
const STOP_SCREENCAST_TIMEOUT_MS = 2000;

/**
 * Records the page as an H.264 mp4 at a constant 25 fps from `Page.startScreencast` JPEG frames.
 *
 * Time alignment: video t=0 is clock t=0 (the recording start), so event `t` values are video
 * times. Each frame is placed by its `metadata.timestamp` (wall seconds) mapped with
 * `clock.fromWallMs`. A frame is written when the next one arrives, repeated until the video
 * reaches the next frame's time. So the first frame also fills the gap from t=0 to its own time
 * (start padding), and a static stretch in the middle repeats the previous frame. Chrome sends
 * no frames while the page is static, so `stop()` holds the last frame until `clock.now()`.
 *
 * Output size: the first frame size, rounded down to even numbers (H.264 yuv420p needs even
 * sizes). Later frames of another size are scaled to fit and padded.
 *
 * `stop()` also works when the CDP session is gone (crash path): it encodes the frames it got.
 */
export async function startVideo(
  cdp: CDPSession,
  clock: Clock,
  outPath: string,
  opts: VideoOptions = {},
): Promise<Video> {
  const ffmpegPath = opts.ffmpegPath ?? findFfmpeg();
  let enc: Encoder | undefined;
  let last: Buffer | undefined;
  let written = 0;
  let mapKey = "";

  /** Writes `last` until the video reaches `atMs`. */
  const holdUntil = (atMs: number) => {
    if (!enc || !last) return;
    const target = Math.round(atMs / FRAME_MS);
    if (target <= written) return;
    enc.write(last, target - written);
    written = target;
  };

  const onFrame = (f: ScreencastFrame) => {
    // Ack first and do not wait: Chrome sends the next frame only after the ack.
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    const jpeg = Buffer.from(f.data, "base64");
    const t =
      typeof f.metadata.timestamp === "number"
        ? clock.fromWallMs(f.metadata.timestamp * 1000)
        : clock.now();
    const size = jpegSize(jpeg);
    if (!enc) {
      if (!size) return; // not a JPEG we can read; wait for the next frame
      enc = new Encoder(ffmpegPath, outPath, even(size.width), even(size.height));
      const { deviceWidth, deviceHeight } = f.metadata;
      opts.onFirstFrame?.({
        width: enc.width,
        height: enc.height,
        ...(deviceWidth && deviceHeight ? { cssWidth: deviceWidth, cssHeight: deviceHeight } : {}),
      });
    }
    if (size) {
      // A later frame of another size is scaled and padded into the video (see Encoder), so
      // the CSS px -> video px map changes with it.
      const css = { width: f.metadata.deviceWidth || size.width, height: f.metadata.deviceHeight || size.height };
      const key = `${size.width}x${size.height}/${css.width}x${css.height}`;
      if (key !== mapKey) {
        mapKey = key;
        opts.onFrameMap?.(frameMap({ width: enc.width, height: enc.height }, size, css), css);
      }
    }
    holdUntil(t);
    last = jpeg;
  };

  cdp.on("Page.screencastFrame", onFrame);
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: opts.quality ?? 80,
    maxWidth: opts.maxWidth ?? 1920,
    maxHeight: opts.maxHeight ?? 1080,
    everyNthFrame: 1,
  });

  let stopping: Promise<VideoResult> | undefined;
  const stop = async (): Promise<VideoResult> => {
    cdp.off("Page.screencastFrame", onFrame);
    await withTimeout(cdp.send("Page.stopScreencast"), STOP_SCREENCAST_TIMEOUT_MS).catch(() => {});
    if (!enc || !last) throw new Error("video: no screencast frames received");
    holdUntil(clock.now());
    if (written === 0) {
      enc.write(last);
      written = 1;
    }
    await enc.finish();
    return {
      durationMs: Math.round(written * FRAME_MS),
      width: enc.width,
      height: enc.height,
    };
  };

  return { stop: () => (stopping ??= stop()), kill: () => enc?.kill() };
}

/** One ffmpeg process. Writes queue up and respect stdin backpressure (`drain`). */
class Encoder {
  private readonly proc: ChildProcessWithoutNullStreams;
  /** Runs of frames: `n` copies of `buf`. A long static gap is one entry. */
  private readonly queue: { buf: Buffer; n: number }[] = [];
  /** Set while `pump()` runs; resolves when the queue is empty. */
  private pumping: Promise<void> | undefined;
  private stderr = "";
  private spawnError: NodeJS.ErrnoException | undefined;
  private dead = false;
  private killed = false;
  private readonly exited: Promise<number | null>;

  constructor(
    private readonly bin: string,
    outPath: string,
    readonly width: number,
    readonly height: number,
  ) {
    const w = width;
    const h = height;
    // Even size by trunc, not `force_divisible_by` (ffmpeg 4.3+): the static ffmpeg from npm
    // (used in CI, see @lookhere/playwright) is 4.1 on Linux.
    const vf =
      `scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
      `scale=trunc(iw/2)*2:trunc(ih/2)*2,` +
      `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
    // prettier-ignore
    const args = [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "image2pipe", "-framerate", String(FPS), "-i", "-",
      "-vf", vf,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      outPath,
    ];
    this.proc = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.exited = new Promise((resolve) => {
      this.proc.once("error", (err: NodeJS.ErrnoException) => {
        this.spawnError = err;
        this.dead = true;
        resolve(null);
      });
      this.proc.once("close", (code) => {
        this.dead = true;
        resolve(code);
      });
    });
    this.proc.stdout.resume();
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (d: string) => {
      this.stderr = (this.stderr + d).slice(-STDERR_MAX);
    });
    // EPIPE when ffmpeg dies early; the exit code and stderr tell the real reason.
    this.proc.stdin.on("error", () => (this.dead = true));
  }

  /** Queues `n` copies of the JPEG `buf`. */
  write(buf: Buffer, n = 1): void {
    if (this.dead || n <= 0) return;
    this.queue.push({ buf, n });
    // One pump at a time; it drains everything queued while it runs.
    this.pumping ??= this.pump();
  }

  private async pump(): Promise<void> {
    const stdin = this.proc.stdin;
    // Yield once, so a burst of sync `write()` calls lands in the queue before we start.
    await Promise.resolve();
    try {
      await this.drainQueue(stdin);
    } finally {
      if (this.dead) this.queue.length = 0;
      this.pumping = undefined;
    }
  }

  private async drainQueue(stdin: NodeJS.WritableStream): Promise<void> {
    while (this.queue.length > 0 && !this.dead) {
      const run = this.queue[0]!;
      if (--run.n === 0) this.queue.shift();
      if (!stdin.write(run.buf)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            stdin.off("drain", done);
            stdin.off("close", done);
            stdin.off("error", done);
            resolve();
          };
          stdin.on("drain", done);
          stdin.on("close", done);
          stdin.on("error", done);
        });
      }
    }
  }

  kill(): void {
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    this.killed = true;
    this.dead = true;
    this.queue.length = 0;
    this.proc.kill("SIGKILL");
  }

  async finish(): Promise<void> {
    while (this.pumping) await this.pumping;
    if (!this.dead) this.proc.stdin.end();
    const code = await this.exited;
    if (this.spawnError) {
      if (this.spawnError.code === "ENOENT") {
        throw new Error(`ffmpeg not found (${this.bin}). Install ffmpeg or set LOOKHERE_FFMPEG.`);
      }
      throw new Error(`ffmpeg failed to start (${this.bin}): ${this.spawnError.message}`);
    }
    if (this.killed) throw new Error("ffmpeg was killed (it did not finish in time)");
    if (code !== 0) {
      throw new Error(`ffmpeg exited with code ${code}:\n${this.stderr.trim()}`);
    }
  }
}

type Size = { width: number; height: number };

/**
 * CSS px -> video px for a frame of `jpeg` size that shows `css` px of the page, in a video of
 * `out` size. Same math as the Encoder filter: fit inside (ffmpeg `force_original_aspect_ratio=
 * decrease`), round down to even, center with bars (pad x/y round down to even for yuv420p).
 * Example: video 1440x812 (first frame), the page then emulates 1440x900: the frame is drawn
 * 1298x812 with 70 px bars left and right, scale 0.9014 and offset x 70.
 */
export function frameMap(out: Size, jpeg: Size, css: Size): FrameMap {
  let w = out.width;
  let h = out.height;
  if (jpeg.width !== out.width || jpeg.height !== out.height) {
    w = Math.min(out.width, Math.round((out.height * jpeg.width) / jpeg.height));
    h = Math.min(out.height, Math.round((out.width * jpeg.height) / jpeg.width));
    w -= w % 2;
    h -= h % 2;
  }
  const ox = Math.floor((out.width - w) / 2) & ~1;
  const oy = Math.floor((out.height - h) / 2) & ~1;
  return {
    size: { width: out.width, height: out.height },
    scale: { x: w / css.width, y: h / css.height },
    ...(ox || oy ? { offset: { x: ox, y: oy } } : {}),
  };
}

/** `$LOOKHERE_FFMPEG`, then `ffmpeg` on PATH, then Homebrew paths. */
export function findFfmpeg(): string {
  const ffmpeg = envVar("FFMPEG");
  if (ffmpeg) return ffmpeg;
  const dirs = (process.env.PATH ?? "").split(":").filter(Boolean);
  for (const d of [...dirs, "/opt/homebrew/bin", "/usr/local/bin"]) {
    const p = `${d}/ffmpeg`;
    if (existsSync(p)) return p;
  }
  return "ffmpeg";
}

/** Pixel size from the JPEG SOF marker. */
export function jpegSize(b: Buffer): { width: number; height: number } | undefined {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return undefined;
}

function even(n: number): number {
  return Math.max(2, n - (n % 2));
}
