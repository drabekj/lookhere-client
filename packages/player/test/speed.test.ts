import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Annotation, RecordingEvent, Mark, Skip } from "@lookhere/format/browser";
import type { Manifest } from "@lookhere/format/browser";
import { fastRate, introProtectMs,
  QUIET_RATE, segmentAt, speedSegments, timeSavedMs, type SpeedInput } from "../src/player/speed";
import { cursorTrack, cursorWindows } from "../src/player/cursorPath";
import { INTRO_DEFAULT_MS, INTRO_FADE_MS } from "../src/player/IntroCard";
import { makeRecording } from "./fixtures";
import { usePlayhead } from "../src/player/usePlayhead";
import { useSpeedUp } from "../src/player/useSpeedUp";

const skip = (fromMs: number, toMs: number, over: Partial<Skip> = {}): Skip => ({
  id: `s${fromMs}`,
  fromMs,
  toMs,
  source: "agent",
  author: "Claude",
  ...over,
});
const mark = (atMs: number, over: Partial<Mark> = {}): Mark => ({ id: `m${atMs}`, atMs, label: `Step ${atMs}`, author: "Claude", ...over });
// The cursor track is required: the player builds it with the real video size.
const input = (over: Partial<SpeedInput> = {}): SpeedInput => ({
  skips: [],
  marks: [],
  events: [],
  annotations: [],
  cues: [],
  durationMs: 60_000,
  cursor: cursorTrack(over.events ?? [], { width: 1920, height: 1080 }),
  ...over,
});

describe("speedSegments", () => {
  it("returns one 4x segment for an agent skip, with its reason", () => {
    expect(speedSegments(input({ skips: [skip(2000, 8000, { reason: "loading" })] }))).toEqual([
      { fromMs: 2000, toMs: 8000, rate: 4, reason: "loading" },
    ]);
  });

  it("gives a default reason for auto and agent skips", () => {
    const out = speedSegments(input({ skips: [skip(0, 5000, { source: "auto" }), skip(10_000, 15_000)] }));
    expect(out.map((s) => s.reason)).toEqual(["screen does not change", "marked boring by the agent"]);
  });

  it("merges overlapping skips and joins their reasons", () => {
    const out = speedSegments(input({ skips: [skip(1000, 5000, { reason: "loading" }), skip(4000, 9000, { reason: "spinner" })] }));
    expect(out).toEqual([{ fromMs: 1000, toMs: 9000, rate: 4, reason: "loading, spinner" }]);
  });

  it("a dull mark spans to the next mark (or the end), minus the mark padding", () => {
    const marks = [mark(1000, { dull: true, label: "Wait" }), mark(10_000), mark(20_000, { dull: true, label: "Tail" })];
    const out = speedSegments(input({ marks, durationMs: 30_000 }));
    expect(out).toEqual([
      { fromMs: 1800, toMs: 9700, rate: 4, reason: "dull step: Wait" },
      { fromMs: 20_800, toMs: 30_000, rate: 4, reason: "dull step: Tail" },
    ]);
  });

  it("cuts out narration cues, intro and annotations", () => {
    const annotations = [{ id: "a", fromMs: 9000, toMs: 11_000 } as Annotation];
    const out = speedSegments(
      input({ skips: [skip(0, 20_000)], introMs: 2000, cues: [{ startMs: 4000, endMs: 6000 }], annotations }),
    );
    // Cue starts are padded 250 ms: the boost drops one render late. Cue ends get the calm (700 ms here).
    expect(out.map(({ fromMs, toMs }) => [fromMs, toMs])).toEqual([
      [2000, 3750],
      [6700, 9000],
      [11_000, 20_000],
    ]);
  });

  it("protects errors +-1 s, actions +-400 ms (a click with no point has no cursor), not network or info", () => {
    const events: RecordingEvent[] = [
      { t: 5000, type: "error", text: "boom" },
      { t: 12_000, type: "console", level: "error", text: "bad" },
      { t: 15_000, type: "console", level: "log", text: "ok" },
      { t: 18_000, type: "action", kind: "click", selector: "button" },
      { t: 19_000, type: "info", text: "hi" },
      { t: 22_000, type: "action", kind: "keypress", selector: "input", value: "Enter" },
    ];
    const out = speedSegments(input({ skips: [skip(0, 25_000)], events }));
    expect(out.map(({ fromMs, toMs }) => [fromMs, toMs])).toEqual([
      [0, 4000],
      [6000, 11_000],
      [13_000, 17_600],
      [18_400, 21_600],
      [22_400, 25_000],
    ]);
  });

  it("protects every cursor window: travel in, hover rest, click linger (hover-only moves too)", () => {
    const events: RecordingEvent[] = [
      { t: 10_000, type: "action", kind: "move", selector: "", x: 900, y: 500 },
      { t: 30_000, type: "action", kind: "click", selector: "b", x: 100, y: 100 },
    ];
    const cursor = cursorTrack(events, { width: 1920, height: 1080 });
    const wins = cursorWindows(cursor);
    expect(wins).toHaveLength(2);
    // Hover: travel in (up to 1.2 s), rest 3 s, fade out.
    expect(wins[0]!.toMs).toBe(10_000 + 3000 + 250);
    expect(wins[0]!.fromMs).toBeLessThan(10_000 - 400);
    const out = speedSegments(input({ skips: [skip(0, 40_000)], events, cursor }));
    expect(out.map(({ fromMs, toMs }) => [fromMs, toMs])).toEqual([
      [0, wins[0]!.fromMs],
      [wins[0]!.toMs, wins[1]!.fromMs],
      [wins[1]!.toMs, 40_000],
    ]);
    // The video size changes the first entry (and so the window): speed uses the track it gets.
    const corner: RecordingEvent[] = [{ t: 10_000, type: "action", kind: "move", selector: "", x: 100, y: 100 }];
    const big = cursorTrack(corner, { width: 1920, height: 1080 });
    const small = cursorTrack(corner, { width: 300, height: 300 });
    expect(cursorWindows(small)[0]!.fromMs).toBeGreaterThan(cursorWindows(big)[0]!.fromMs);
    const smallOut = speedSegments(input({ skips: [skip(0, 40_000)], events: corner, cursor: small }));
    expect(smallOut[0]!.toMs).toBe(cursorWindows(small)[0]!.fromMs);
  });

  it("drops pieces shorter than 1200 ms", () => {
    const cues = [{ startMs: 1100, endMs: 3000 }];
    // The cue tail (calm 700 ms) protects up to 3700.
    expect(speedSegments(input({ skips: [skip(0, 4800)], cues }))).toEqual([]);
    expect(speedSegments(input({ skips: [skip(0, 4900)], cues })).map((s) => s.fromMs)).toEqual([3700]);
  });

  it("clamps to the video and ignores empty skips", () => {
    const out = speedSegments(input({ skips: [skip(55_000, 90_000), skip(3000, 3000)] }));
    expect(out.map(({ fromMs, toMs }) => [fromMs, toMs])).toEqual([[55_000, 60_000]]);
  });

  it("overlapping protected holes cut one gap", () => {
    const annotations = [{ id: "a", fromMs: 5000, toMs: 8000 } as Annotation, { id: "b", fromMs: 7000, toMs: 9000 } as Annotation];
    const events: RecordingEvent[] = [{ t: 6000, type: "error", text: "boom" }];
    const out = speedSegments(input({ skips: [skip(2000, 14_000)], annotations, events }));
    expect(out.map(({ fromMs, toMs }) => [fromMs, toMs])).toEqual([
      [2000, 5000],
      [9000, 14_000],
    ]);
  });

  it("a skip fully past the duration gives nothing", () => {
    expect(speedSegments(input({ skips: [skip(70_000, 80_000)] }))).toEqual([]);
  });

  it("narration audio without loaded cues: no segments (audio follows the video rate)", () => {
    expect(speedSegments(input({ skips: [skip(0, 20_000)], narration: true }))).toEqual([]);
    const cues = [{ startMs: 30_000, endMs: 31_000 }];
    expect(speedSegments(input({ skips: [skip(0, 20_000)], narration: true, cues }))).toHaveLength(1);
  });

  it("no skips, no dull marks: no segments", () => {
    expect(speedSegments(input({ marks: [mark(1000)] }))).toEqual([]);
  });

  it("quiet: long parts with nothing said, done or shown play at 2x; short pauses stay", () => {
    const cues = [{ startMs: 1000, endMs: 3000 }, { startMs: 9000, endMs: 10_000 }];
    const out = speedSegments(input({ marks: [mark(1000)], cues, quiet: true, durationMs: 11_000 }));
    // 3000 + calm (700) .. 9000 - CUE_LEAD (250): quiet, >= 2500 ms. 10700 .. 11000: too short.
    expect(out).toEqual([{ fromMs: 3700, toMs: 8750, rate: QUIET_RATE, reason: "waiting, nothing happens" }]);
  });

  it("no fast or quiet part inside a cue tail (cue end + calm)", () => {
    // A 5 s cue: calm 1000 ms, so 6000 .. 7000 stays at the user rate (the frozen hold after a clip).
    const cues = [{ startMs: 1000, endMs: 6000 }];
    for (const quiet of [false, true]) {
      const out = speedSegments(input({ skips: [skip(0, 20_000)], cues, quiet, durationMs: 20_000 }));
      expect(out.some((s) => s.fromMs < 7000 && s.toMs > 6000)).toBe(false);
      expect(out.find((s) => s.fromMs >= 6000)!.fromMs).toBe(7000);
    }
  });

  it("quiet parts do not overlap fast (4x) parts", () => {
    const out = speedSegments(input({ skips: [skip(4000, 6000)], quiet: true, durationMs: 12_000 }));
    expect(out.map((s) => [s.fromMs, s.toMs, s.rate])).toEqual([
      [0, 4000, QUIET_RATE],
      [4000, 6000, 4],
      [6000, 12_000, QUIET_RATE],
    ]);
  });
});

describe("introProtectMs", () => {
  const m = (over: Partial<Manifest>): Manifest => ({ ...makeRecording([]).manifest, ...over });
  it("old files (no intro, no kind): nothing", () => {
    expect(introProtectMs(m({}))).toBeUndefined();
  });
  it("kind only: the default intro plus the fade", () => {
    expect(introProtectMs(m({ kind: "bug" }))).toBe(INTRO_DEFAULT_MS + INTRO_FADE_MS);
    const out = speedSegments(input({ skips: [skip(0, 10_000)], introMs: introProtectMs(m({ kind: "bug" })) }));
    expect(out[0]!.fromMs).toBe(INTRO_DEFAULT_MS + INTRO_FADE_MS);
  });
  it("stored intro: its durMs plus the fade", () => {
    expect(introProtectMs(m({ intro: { text: "Hi", durMs: 5000 } }))).toBe(5000 + INTRO_FADE_MS);
  });
});

describe("speed helpers", () => {
  const segs = [{ fromMs: 1000, toMs: 5000, rate: 4, reason: "x" }];
  it("segmentAt: from is inside, to is not", () => {
    expect(segmentAt(segs, 1000)).toBe(segs[0]);
    expect(segmentAt(segs, 4999)).toBe(segs[0]);
    expect(segmentAt(segs, 5000)).toBeUndefined();
  });
  it("timeSavedMs: 4 s at 4x saves 3 s", () => {
    expect(timeSavedMs(segs)).toBe(3000);
  });
  it("fastRate caps at 16", () => {
    expect(fastRate(2, 4)).toBe(8);
    expect(fastRate(8, 4)).toBe(16);
  });
});

/** A fake video: currentTime, playbackRate with ratechange, play/pause with events. */
function fakeVideo() {
  const video = document.createElement("video");
  let current = 0;
  let rate = 1;
  let paused = true;
  Object.defineProperty(video, "currentTime", {
    get: () => current,
    set: (v: number) => {
      current = v;
      video.dispatchEvent(new Event("seeked"));
    },
  });
  Object.defineProperty(video, "playbackRate", {
    get: () => rate,
    set: (v: number) => {
      if (v === rate) return;
      rate = v;
      video.dispatchEvent(new Event("ratechange"));
    },
  });
  Object.defineProperty(video, "paused", { get: () => paused });
  video.play = () => {
    paused = false;
    video.dispatchEvent(new Event("play"));
    return Promise.resolve();
  };
  video.pause = () => {
    paused = true;
    video.dispatchEvent(new Event("pause"));
  };
  return video;
}

describe("usePlayhead boost, no video", () => {
  it("the fallback clock runs at user rate x boost", () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const frame = (now: number) => act(() => frames.shift()?.(now));
    const { result } = renderHook(() => usePlayhead({ current: null }, 10_000));
    act(() => result.current.setRate(2));
    act(() => result.current.setBoost(4));
    act(() => result.current.play());
    frame(0);
    frame(100);
    expect(result.current.t).toBe(800);
    expect(result.current.rate).toBe(2);
    raf.mockRestore();
    caf.mockRestore();
  });
});

describe("useSpeedUp", () => {
  const segs = [{ fromMs: 2000, toMs: 6000, rate: 4, reason: "loading" }];

  function setup(on = true) {
    const video = fakeVideo();
    const ref = { current: video };
    const hook = renderHook(
      ({ on }) => {
        const playhead = usePlayhead(ref, 10_000);
        const active = useSpeedUp(playhead, segs, on);
        return { playhead, active };
      },
      { initialProps: { on } },
    );
    return { video, ...hook };
  }

  it("plays 4x inside a segment while playing, user rate stays 1", () => {
    const { video, result } = setup();
    act(() => result.current.playhead.seek(3000));
    expect(video.playbackRate).toBe(1);
    act(() => result.current.playhead.play());
    expect(video.playbackRate).toBe(4);
    expect(result.current.playhead.rate).toBe(1);
    expect(result.current.active?.reason).toBe("loading");
  });

  it("back to the user rate when it leaves the segment or pauses", () => {
    const { video, result } = setup();
    act(() => result.current.playhead.seek(3000));
    act(() => result.current.playhead.play());
    act(() => result.current.playhead.seek(7000));
    expect(video.playbackRate).toBe(1);
    act(() => result.current.playhead.seek(3000));
    expect(video.playbackRate).toBe(4);
    act(() => result.current.playhead.pause());
    expect(video.playbackRate).toBe(1);
    expect(result.current.active).toBeUndefined();
  });

  it("multiplies the user rate and caps at 16", () => {
    const { video, result } = setup();
    act(() => result.current.playhead.setRate(2));
    act(() => result.current.playhead.seek(3000));
    act(() => result.current.playhead.play());
    expect(video.playbackRate).toBe(8);
    act(() => result.current.playhead.setRate(8));
    expect(video.playbackRate).toBe(16);
    expect(result.current.playhead.rate).toBe(8);
  });

  it("off: plays at the user rate", () => {
    const { video, result, rerender } = setup(false);
    act(() => result.current.playhead.seek(3000));
    act(() => result.current.playhead.play());
    expect(video.playbackRate).toBe(1);
    rerender({ on: true });
    expect(video.playbackRate).toBe(4);
    rerender({ on: false });
    expect(video.playbackRate).toBe(1);
  });

  it("a native rate change becomes the user rate, boost comes back", () => {
    const { video, result } = setup();
    act(() => result.current.playhead.seek(3000));
    act(() => result.current.playhead.play());
    act(() => {
      video.playbackRate = 1.5;
    });
    expect(result.current.playhead.rate).toBe(1.5);
    expect(video.playbackRate).toBe(6);
  });
});
