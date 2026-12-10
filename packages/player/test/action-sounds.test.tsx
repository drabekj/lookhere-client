import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { makeRecording } from "./fixtures";
import type { Sound } from "../src/player/soundPlan";
import {
  BASE_GAIN,
  LATE_MS,
  LOOKAHEAD_MS,
  SOUNDS_KEY,
  SoundScheduler,
  readSoundsOn,
  useSoundsOn,
  type AudioContextLike,
  type VideoLike,
} from "../src/player/useActionSounds";

// A fake AudioContext: the test sets currentTime; each source records start(when) and stop().
type FakeSource = {
  buffer: unknown;
  playbackRate: { value: number };
  connect: (n: unknown) => void;
  disconnect: () => void;
  start: (when?: number) => void;
  stop: () => void;
  onended: (() => void) | null;
  startedAt?: number;
  stopped: boolean;
  gain?: number;
};
function fakeCtx() {
  const sources: FakeSource[] = [];
  const gains: { gain: { value: number } }[] = [];
  const ctx = {
    currentTime: 100,
    state: "suspended",
    baseLatency: 0,
    outputLatency: 0,
    onstatechange: null as (() => void) | null,
    destination: {},
    // Like a real context: resume changes the state and fires statechange.
    resume: vi.fn(async () => {
      ctx.state = "running";
      ctx.onstatechange?.();
    }),
    close: vi.fn(async () => {}),
    createGain() {
      const g = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
      gains.push(g);
      return g;
    },
    createBufferSource() {
      const s: FakeSource = {
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        stopped: false,
        connect(n) {
          // The per-sound gain node: keep its level on the source for the asserts.
          if (n && typeof n === "object" && "gain" in n) s.gain = (n as { gain: { value: number } }).gain.value;
        },
        disconnect() {},
        start(when) {
          s.startedAt = when ?? 0;
        },
        stop() {
          s.stopped = true;
        },
      };
      sources.push(s);
      return s;
    },
    decodeAudioData: vi.fn(async (b: ArrayBuffer) => ({ bytes: b.byteLength })),
  };
  return { ctx, sources, gains };
}

// A fake video: times in seconds like the real one, events fired by the test.
function fakeVideo() {
  const listeners = new Map<string, Set<() => void>>();
  const v = {
    currentTime: 0,
    playbackRate: 1,
    paused: true,
    seeking: false,
    muted: false,
    volume: 1,
    addEventListener(type: string, fn: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    fire(type: string) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
    count: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  };
  return v;
}

// A timer the test steps by hand.
function fakeTimer() {
  let fn: (() => void) | null = null;
  return {
    setInterval: (f: () => void) => {
      fn = f;
      return 1;
    },
    clearInterval: () => {
      fn = null;
    },
    run: () => fn?.(),
    get active() {
      return fn !== null;
    },
  };
}

const flush = () => act(async () => {});
/** One distinct fake WAV per kind: decodeAudioData returns its byte length, so a buffer shows its kind. */
const SOUNDS4 = { click: "AAAA", tick: "AAAAAAAA", key: "AAAAAAAAAAAA", submit: "AAAAAAAAAAAAAAAA" };
const click = (t: number, gain = 1): Sound => ({ t, kind: "click", rate: 1, gain });

async function setup(plan: Sound[], on = true) {
  const { ctx, sources, gains } = fakeCtx();
  const video = fakeVideo();
  const timer = fakeTimer();
  const s = new SoundScheduler(video as unknown as VideoLike, {
    createContext: () => ctx as unknown as AudioContextLike,
    timer,
    sounds: SOUNDS4,
  });
  s.setPlan(plan);
  s.setOn(on);
  // Start playing at the given video time (seconds), like a user press.
  const play = async (atSec = video.currentTime) => {
    video.currentTime = atSec;
    video.paused = false;
    video.fire("play");
    await flush();
  };
  const started = () => sources.filter((x) => x.startedAt !== undefined);
  return { ctx, sources, gains, video, timer, s, play, started, master: () => gains[0]! };
}

describe("SoundScheduler timing", () => {
  for (const rate of [1, 1.5, 2]) {
    it(`starts each sound at ctxNow + (t - videoT) / rate (rate ${rate})`, async () => {
      const { ctx, video, timer, play, started } = await setup([click(1100), click(1180), click(1450)]);
      video.playbackRate = rate;
      ctx.currentTime = 200;
      // The first loop runs as soon as the buffers are ready.
      await play(1.0);
      timer.run();
      // In the window (200 ms of audio = 200 x rate video ms, at most 1400): 1100 and 1180. 1450 is later.
      const s = started();
      expect(s).toHaveLength(2);
      expect(s[0]!.startedAt!).toBeCloseTo(200 + 0.1 / rate, 3);
      expect(s[1]!.startedAt!).toBeCloseTo(200 + 0.18 / rate, 3);
      // Next loop: the video moved on; 1450 is now in the window, the others are not scheduled again.
      video.currentTime = 1.3;
      ctx.currentTime = 200.5;
      timer.run();
      expect(started()).toHaveLength(3);
      expect(started()[2]!.startedAt!).toBeCloseTo(200.5 + 0.15 / rate, 3);
    });
  }

  it("uses the buffer playbackRate for the pitch and the gain per sound", async () => {
    const { timer, play, started } = await setup([{ t: 1050, kind: "tick", rate: 1.06, gain: 0.45 }]);
    await play(1.0);
    timer.run();
    expect(started()[0]!.playbackRate.value).toBe(1.06);
    expect(started()[0]!.gain).toBe(0.45);
  });

  it("plays each kind with its own buffer: click, tick, key, submit", async () => {
    const plan: Sound[] = (["click", "tick", "key", "submit"] as const).map((kind, i) => ({ t: 1010 + i * 20, kind, rate: 1, gain: 1 }));
    const { timer, play, started } = await setup(plan);
    await play(1.0);
    timer.run();
    expect(started().map((x) => (x.buffer as { bytes: number }).bytes)).toEqual([3, 6, 9, 12]);
  });

  it("drops sounds that are more than 30 ms late, and plays a slightly late one now", async () => {
    const { ctx, video, timer, play, started } = await setup([click(1000), click(1100)]);
    await play(0);
    expect(started()).toHaveLength(0);
    // The loop runs late: video at 1.12 s. 1100 is 20 ms late (plays now), 1000 is 120 ms late (dropped).
    video.currentTime = 1.12;
    timer.run();
    expect(started()).toHaveLength(1);
    expect(started()[0]!.startedAt).toBe(ctx.currentTime);
    expect(LATE_MS).toBe(30);
    expect(LOOKAHEAD_MS).toBe(200);
  });

  it("pause stops the pending sources and schedules nothing while paused", async () => {
    const { video, timer, play, started } = await setup([click(1100), click(1150)]);
    await play(1.0);
    timer.run();
    expect(started()).toHaveLength(2);
    video.paused = true;
    video.fire("pause");
    expect(started().every((x) => x.stopped)).toBe(true);
    timer.run();
    expect(started()).toHaveLength(2);
  });

  it("seek stops the pending sources; nothing while seeking; schedules again from the new time", async () => {
    const { video, timer, play, started } = await setup([click(1100), click(5050)]);
    await play(1.0);
    timer.run();
    expect(started()).toHaveLength(1);
    video.seeking = true;
    video.fire("seeking");
    expect(started()[0]!.stopped).toBe(true);
    video.currentTime = 5.0;
    timer.run();
    expect(started()).toHaveLength(1);
    video.seeking = false;
    video.fire("seeked");
    timer.run();
    expect(started()).toHaveLength(2);
    expect(started()[1]!.stopped).toBe(false);
  });

  it("a sound just before the play point does not play again after pause and play", async () => {
    const { video, timer, play, started } = await setup([click(1100)]);
    await play(1.0);
    timer.run();
    video.currentTime = 1.11;
    video.paused = true;
    video.fire("pause");
    await play(1.11);
    timer.run();
    expect(started()).toHaveLength(1);
  });

  it("a rate change mid-play stops the pending sources and schedules them again at the new rate", async () => {
    const { ctx, video, timer, play, started } = await setup([click(1100)]);
    await play(1.0);
    timer.run();
    expect(started()[0]!.startedAt!).toBeCloseTo(100.1, 3);
    video.playbackRate = 2;
    ctx.currentTime = 100.01;
    video.currentTime = 1.02;
    video.fire("ratechange");
    expect(started()[0]!.stopped).toBe(true);
    expect(started()).toHaveLength(2);
    expect(started()[1]!.startedAt!).toBeCloseTo(100.01 + 0.08 / 2, 3);
  });

  it("a buffering stall stops the pending sources until the video plays again", async () => {
    const { video, timer, play, started } = await setup([click(1100)]);
    await play(1.0);
    video.fire("waiting");
    expect(started()[0]!.stopped).toBe(true);
    timer.run();
    expect(started()).toHaveLength(1);
    video.fire("playing");
    expect(started()).toHaveLength(2);
  });

  it("a sound that started early (output latency) does not play again after a stall or a pause", async () => {
    const { ctx, video, timer, play, started } = await setup([click(1100)]);
    ctx.baseLatency = 0.01;
    ctx.outputLatency = 0.03;
    await play(1.0);
    timer.run();
    expect(started()[0]!.startedAt!).toBeCloseTo(100.06, 6);
    // The sound plays now; the video is still before its t (the speaker is 40 ms behind).
    ctx.currentTime = 100.07;
    video.currentTime = 1.07;
    video.fire("waiting");
    video.fire("playing");
    timer.run();
    video.paused = true;
    video.fire("pause");
    await play(1.07);
    timer.run();
    expect(started()).toHaveLength(1);
    // A seek back before the sound: it plays again.
    video.currentTime = 1.0;
    video.seeking = true;
    video.fire("seeking");
    video.seeking = false;
    video.fire("seeked");
    timer.run();
    expect(started()).toHaveLength(2);
  });

  it("master gain: muted = 0, volume 0.5 = 0.5 * BASE, follows volumechange", async () => {
    const { video, play, master } = await setup([click(1100)]);
    video.volume = 0.5;
    await play(1.0);
    expect(master().gain.value).toBeCloseTo(0.5 * BASE_GAIN, 6);
    video.muted = true;
    video.fire("volumechange");
    expect(master().gain.value).toBe(0);
    video.muted = false;
    video.volume = 1;
    video.fire("volumechange");
    expect(master().gain.value).toBeCloseTo(BASE_GAIN, 6);
    expect(BASE_GAIN).toBeCloseTo(Math.pow(10, -18 / 20), 6);
  });

  it("on = false schedules nothing; turning it off stops the pending sources", async () => {
    const off = await setup([click(1100)], false);
    await off.play(1.0);
    off.timer.run();
    expect(off.started()).toHaveLength(0);

    const on = await setup([click(1100)]);
    await on.play(1.0);
    on.timer.run();
    on.s.setOn(false);
    expect(on.started()[0]!.stopped).toBe(true);
    on.timer.run();
    expect(on.started()).toHaveLength(1);
  });

  it("a new plan stops the pending sources", async () => {
    const { timer, play, started, s } = await setup([click(1100)]);
    await play(1.0);
    timer.run();
    s.setPlan([click(1150)]);
    expect(started()[0]!.stopped).toBe(true);
    timer.run();
    expect(started()).toHaveLength(2);
  });

  it("creates and resumes the context on the first play only, decodes the buffers once", async () => {
    const created = vi.fn();
    const { ctx } = fakeCtx();
    const video = fakeVideo();
    const timer = fakeTimer();
    const s = new SoundScheduler(video as unknown as VideoLike, {
      createContext: () => {
        created();
        return ctx as unknown as AudioContextLike;
      },
      timer,
      sounds: SOUNDS4,
    });
    s.setPlan([click(1100)]);
    expect(created).not.toHaveBeenCalled();
    video.paused = false;
    video.fire("play");
    await flush();
    video.fire("pause");
    video.fire("play");
    await flush();
    expect(created).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalled();
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(4);
    s.dispose();
    expect(video.count()).toBe(0);
    expect(timer.active).toBe(false);
  });

  it("is a no-op without WebAudio", async () => {
    const video = fakeVideo();
    const timer = fakeTimer();
    const s = new SoundScheduler(video as unknown as VideoLike, { createContext: () => null, timer });
    s.setPlan([click(100)]);
    video.paused = false;
    expect(() => {
      video.fire("play");
      timer.run();
      video.fire("ratechange");
      video.fire("pause");
      s.dispose();
    }).not.toThrow();
    await flush();
  });
});

describe("SoundScheduler at fast rates, suspended context, latency", () => {
  // A simulated clock: each loop moves the audio clock by a jittery 45-60 ms and the video by that x rate.
  for (const rate of [4, 8]) {
    it(`at rate ${rate} every sound starts within 16 ms of its ideal time, none skipped`, async () => {
      const plan: Sound[] = [];
      for (let t = 1050; t < 9000; t += 37) plan.push({ t, kind: "tick", rate: 1, gain: 1 });
      const { ctx, video, timer, play, started } = await setup(plan);
      video.playbackRate = rate;
      await play(1.0);
      const ctx0 = ctx.currentTime;
      const ideal = (t: number) => ctx0 + (t - 1000) / 1000 / rate;
      let wall = 0;
      for (let i = 0; wall < 9 / rate; i++) {
        const dt = 0.045 + ((i * 7) % 4) * 0.005;
        wall += dt;
        ctx.currentTime = ctx0 + wall;
        video.currentTime = 1.0 + wall * rate;
        timer.run();
      }
      const s = started();
      expect(s).toHaveLength(plan.length);
      s.forEach((src, i) => expect(Math.abs(src.startedAt! - ideal(plan[i]!.t))).toBeLessThan(0.016));
    });
  }

  it("a rate change keeps a started tail and schedules the future sounds again", async () => {
    const { ctx, video, timer, play, started } = await setup([click(1005), click(1100)]);
    await play(1.0);
    timer.run();
    expect(started()).toHaveLength(2);
    // 1005 started at 100.005; at 100.01 it plays. 1100 has not started yet.
    ctx.currentTime = 100.01;
    video.currentTime = 1.01;
    video.playbackRate = 2;
    video.fire("ratechange");
    expect(started()[0]!.stopped).toBe(false);
    expect(started()[1]!.stopped).toBe(true);
    expect(started()).toHaveLength(3);
    expect(started()[2]!.startedAt!).toBeCloseTo(100.01 + 0.09 / 2, 3);
  });

  it("a suspended context schedules nothing, and nothing bursts on resume", async () => {
    const { ctx, video, timer, play, started } = await setup([click(1100), click(1500), click(3050)]);
    // The browser refuses to resume (no gesture yet).
    ctx.resume.mockImplementation(async () => {});
    await play(1.0);
    for (let i = 0; i < 40; i++) {
      video.currentTime = 1.0 + i * 0.05;
      timer.run();
    }
    expect(started()).toHaveLength(0);
    video.currentTime = 3.0;
    ctx.state = "running";
    ctx.onstatechange?.();
    expect(started()).toHaveLength(1);
    expect(started()[0]!.startedAt!).toBeCloseTo(100.05, 3);
  });

  it("subtracts the output latency, never before now", async () => {
    const { ctx, timer, play, started } = await setup([click(1010), click(1100)]);
    ctx.baseLatency = 0.01;
    ctx.outputLatency = 0.02;
    await play(1.0);
    timer.run();
    expect(started()[0]!.startedAt!).toBeCloseTo(100, 6);
    expect(started()[1]!.startedAt!).toBeCloseTo(100 + 0.1 - 0.03, 6);
  });

  it("unlock() creates and resumes the context from a user gesture, before the play event", async () => {
    const { ctx } = fakeCtx();
    const created = vi.fn(() => ctx as unknown as AudioContextLike);
    const s = new SoundScheduler(fakeVideo() as unknown as VideoLike, { createContext: created, timer: fakeTimer(), sounds: SOUNDS4 });
    s.unlock();
    s.unlock();
    expect(created).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalled();
    await flush();
    s.dispose();
    expect(ctx.onstatechange).toBeNull();
  });
});

describe("Action sounds setting", () => {
  beforeEach(() => window.localStorage.clear());

  it("is on by default and saves a change in localStorage", () => {
    expect(readSoundsOn()).toBe(true);
    const { result } = renderHook(() => useSoundsOn());
    expect(result.current[0]).toBe(true);
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
    expect(window.localStorage.getItem(SOUNDS_KEY)).toBe("false");
    expect(readSoundsOn()).toBe(false);
  });

  it("bad data or blocked storage gives the default", () => {
    window.localStorage.setItem(SOUNDS_KEY, "{bad");
    expect(readSoundsOn()).toBe(true);
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readSoundsOn()).toBe(true);
    spy.mockRestore();
  });
});

describe("Action sounds in the player", () => {
  beforeEach(() => window.localStorage.clear());
  const events = [{ t: 1000, type: "action", kind: "click", selector: "#save", x: 10, y: 10 } as RecordingEvent];
  const openSettings = () => fireEvent.keyDown(screen.getByRole("button", { name: "Playback settings" }), { key: "Enter" });

  it("the checkbox is on by default, toggles and persists", () => {
    const { unmount } = render(<LookHerePlayer recording={makeRecording(events)} media={{ video: "x.mp4" }} />);
    openSettings();
    const item = screen.getByRole("menuitemcheckbox", { name: "Action sounds" });
    expect(item.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(item);
    expect(window.localStorage.getItem(SOUNDS_KEY)).toBe("false");
    unmount();
    render(<LookHerePlayer recording={makeRecording(events)} media={{ video: "x.mp4" }} />);
    openSettings();
    expect(screen.getByRole("menuitemcheckbox", { name: "Action sounds" }).getAttribute("aria-checked")).toBe("false");
  });

  it("no checkbox without sounds or without a video", () => {
    const { unmount } = render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4" }} />);
    openSettings();
    expect(screen.queryByRole("menuitemcheckbox", { name: "Action sounds" })).toBeNull();
    unmount();
    render(<LookHerePlayer recording={makeRecording(events)} media={{}} />);
    openSettings();
    expect(screen.queryByRole("menuitemcheckbox", { name: "Action sounds" })).toBeNull();
  });
});
