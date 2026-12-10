// Action sounds: plays the sound plan in sync with the video, with WebAudio.
// The scheduler is a plain class (fake context, video and timer in tests); the hooks are thin.
import { useCallback, useEffect, useRef, useState } from "react";
import { SOUNDS } from "../sounds/assets";
import type { Sound, SoundKind } from "./soundPlan";

/** Master level at video volume 1: about -18 dB, under the voice. */
export const BASE_GAIN = Math.pow(10, -18 / 20);
/** The scheduler looks this far ahead, in audio clock ms (x playbackRate in video ms). */
export const LOOKAHEAD_MS = 200;
/** A sound later than this (video ms) is dropped: no late sounds. */
export const LATE_MS = 30;
/** Loop period while playing. */
export const LOOP_MS = 50;

// The small parts of WebAudio and of the video element the scheduler uses.
type ParamLike = { value: number };
type NodeLike = { connect(dest: unknown): unknown; disconnect(): void };
type GainLike = NodeLike & { gain: ParamLike };
type SourceLike = NodeLike & {
  buffer: unknown;
  playbackRate: ParamLike;
  onended: (() => void) | null;
  start(when?: number): void;
  stop(): void;
};
export type AudioContextLike = {
  readonly currentTime: number;
  readonly destination: unknown;
  readonly state?: string;
  /** Seconds from start() to the speaker. Missing in some browsers. */
  readonly baseLatency?: number;
  readonly outputLatency?: number;
  onstatechange?: (() => void) | null;
  resume?(): Promise<void>;
  close?(): Promise<void>;
  createGain(): GainLike;
  createBufferSource(): SourceLike;
  decodeAudioData(data: ArrayBuffer): Promise<unknown>;
};
export type VideoLike = {
  /** Seconds. */
  currentTime: number;
  playbackRate: number;
  paused: boolean;
  seeking: boolean;
  muted: boolean;
  volume: number;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
};
export type TimerLike = { setInterval(fn: () => void, ms: number): unknown; clearInterval(id: unknown): void };

export type SchedulerOptions = {
  /** Null = no WebAudio (jsdom, old browsers): the scheduler does nothing. */
  createContext?: () => AudioContextLike | null;
  timer?: TimerLike;
  /** Base64 WAV per sound kind (one buffer each). */
  sounds?: Record<SoundKind, string>;
};

function defaultContext(): AudioContextLike | null {
  try {
    const w = globalThis as { AudioContext?: new () => unknown; webkitAudioContext?: new () => unknown };
    const C = w.AudioContext ?? w.webkitAudioContext;
    return C ? (new C() as AudioContextLike) : null;
  } catch {
    return null;
  }
}

const defaultTimer: TimerLike = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
};

/** A fresh ArrayBuffer per decode: decodeAudioData takes ownership of it. */
function fromBase64(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

const STOP_EVENTS = ["pause", "seeking", "seeked", "ended"] as const;

/**
 * Look-ahead scheduler. Every LOOP_MS while playing, each planned sound with t in
 * [videoT - LATE_MS, videoT + LOOKAHEAD_MS x rate] that is not yet scheduled starts at
 * ctx.currentTime + (t - videoT) / playbackRate - output latency. Pause, seek, a new plan
 * or "off" stop all pending sources; then only sounds from the current time on can play.
 * A rate change stops only sources not yet started and plans them again.
 */
export class SoundScheduler {
  private plan: readonly Sound[] = [];
  private on = true;
  private ctx: AudioContextLike | null = null;
  private noAudio = false;
  private master: GainLike | null = null;
  private buffers: Record<SoundKind, unknown> | null = null;
  private loading = false;
  private loop: unknown = null;
  private disposed = false;
  private stalled = false;
  /** Plan index -> its source and start time (audio clock s), until it ends or stops. */
  private pending = new Map<number, { src: SourceLike; at: number }>();
  /** Plan indexes already scheduled since the last stop, with their start time (audio clock s). */
  private scheduled = new Map<number, number>();
  /** After a stop, sounds before this video ms do not play (they played already, or the viewer jumped past them). */
  private floorMs = 0;
  private readonly createContext: () => AudioContextLike | null;
  private readonly timer: TimerLike;
  private readonly sounds: Record<SoundKind, string>;

  constructor(
    private readonly video: VideoLike,
    opts: SchedulerOptions = {},
  ) {
    this.createContext = opts.createContext ?? defaultContext;
    this.timer = opts.timer ?? defaultTimer;
    this.sounds = opts.sounds ?? SOUNDS;
    video.addEventListener("play", this.onPlay);
    for (const e of STOP_EVENTS) video.addEventListener(e, this.onStop);
    video.addEventListener("ratechange", this.onRate);
    video.addEventListener("volumechange", this.onVolume);
    video.addEventListener("waiting", this.onWaiting);
    video.addEventListener("playing", this.onPlaying);
  }

  setPlan(plan: readonly Sound[]) {
    if (plan === this.plan) return;
    this.stopAll();
    this.plan = plan;
    this.tick();
  }

  setOn(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.stopAll();
    this.tick();
  }

  dispose() {
    this.disposed = true;
    this.stopAll();
    this.stopLoop();
    this.video.removeEventListener("play", this.onPlay);
    for (const e of STOP_EVENTS) this.video.removeEventListener(e, this.onStop);
    this.video.removeEventListener("ratechange", this.onRate);
    this.video.removeEventListener("volumechange", this.onVolume);
    this.video.removeEventListener("waiting", this.onWaiting);
    this.video.removeEventListener("playing", this.onPlaying);
    if (this.ctx) {
      this.ctx.onstatechange = null;
      this.ctx.close?.().catch(() => {});
    }
    this.ctx = null;
  }

  /**
   * Creates or resumes the context. Call it inside a user gesture (the play click or key):
   * Safari allows audio only there. The play event calls it too.
   */
  unlock() {
    if (this.disposed) return;
    if (!this.ctx && !this.noAudio) {
      this.ctx = this.createContext();
      if (!this.ctx) this.noAudio = true;
      else this.setupContext(this.ctx);
    }
    try {
      if (this.ctx && this.ctx.state !== "running") this.ctx.resume?.().catch(() => {});
    } catch {
      // Resume refused: the next gesture tries again.
    }
  }

  private onPlay = () => {
    this.stalled = false;
    this.stopAll();
    this.unlock();
    if (!this.ctx) return;
    this.startLoop();
    this.tick();
  };

  private onStop = () => {
    this.stopAll();
    if (this.video.paused) this.stopLoop();
    // seeked: schedule again from the new time.
    this.tick();
  };

  // Sources that play already finish (no cut tails). Sources not started yet are scheduled again at the new rate.
  private onRate = () => {
    const now = this.ctx?.currentTime ?? 0;
    for (const [i, p] of this.pending) {
      if (p.at <= now) continue;
      this.stopSource(p.src);
      this.pending.delete(i);
      this.scheduled.delete(i);
    }
    this.tick();
  };

  // The video stalls to buffer: its time stops, the audio clock does not. Wait for "playing".
  private onWaiting = () => {
    this.stalled = true;
    this.stopAll();
  };

  private onPlaying = () => {
    this.stalled = false;
    this.tick();
  };

  private onVolume = () => {
    if (this.master) this.master.gain.value = this.video.muted ? 0 : this.video.volume * BASE_GAIN;
  };

  private setupContext(ctx: AudioContextLike) {
    try {
      // Suspended (tab in the background, no gesture yet): its clock stops, so drop what is pending.
      // Running again: schedule from the current video time; nothing old bursts out.
      ctx.onstatechange = () => {
        this.stopAll();
        this.tick();
      };
      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      this.onVolume();
    } catch {
      this.ctx = null;
      this.noAudio = true;
      return;
    }
    if (this.loading) return;
    this.loading = true;
    // Decoded once per context, on the first play.
    const kinds = Object.keys(this.sounds) as SoundKind[];
    Promise.all(kinds.map((k) => ctx.decodeAudioData(fromBase64(this.sounds[k]))))
      .then((decoded) => {
        if (this.disposed) return;
        this.buffers = Object.fromEntries(kinds.map((k, i) => [k, decoded[i]])) as Record<SoundKind, unknown>;
        this.tick();
      })
      .catch(() => {
        // Bad audio data: no sounds, no error.
      });
  }

  private startLoop() {
    if (this.loop === null) this.loop = this.timer.setInterval(() => this.tick(), LOOP_MS);
  }

  private stopLoop() {
    if (this.loop !== null) this.timer.clearInterval(this.loop);
    this.loop = null;
  }

  private stopSource(src: SourceLike) {
    try {
      src.onended = null;
      src.stop();
      src.disconnect();
    } catch {
      // Not started yet or already done.
    }
  }

  private stopAll() {
    for (const p of this.pending.values()) this.stopSource(p.src);
    this.pending.clear();
    // A sound starts up to the output latency before its t. If it started already, it was heard:
    // the floor goes past its t, so a stall or a pause does not play it again.
    // Only inside that early window, and only a seek moves the floor back (the sound plays again).
    const base = this.video.currentTime * 1000;
    let floor = this.video.seeking ? base : Math.max(base, this.floorMs);
    const ctx = this.ctx;
    if (ctx) {
      const rate = this.video.playbackRate > 0 ? this.video.playbackRate : 1;
      const earlyMs = ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000 * rate + 1;
      const now = base;
      for (const [i, at] of this.scheduled) {
        const t = this.plan[i]?.t;
        if (t !== undefined && at <= ctx.currentTime && t >= now && t - now <= earlyMs) floor = Math.max(floor, t + 0.001);
      }
    }
    this.scheduled.clear();
    this.floorMs = floor;
  }

  /** One scheduler pass. Safe to call at any time. */
  private tick() {
    const { ctx, master, buffers, video } = this;
    if (!ctx || !master || !buffers || !this.on || this.stalled || video.paused || video.seeking || this.disposed) return;
    if (ctx.state !== undefined && ctx.state !== "running") return;
    const now = video.currentTime * 1000;
    const rate = video.playbackRate > 0 ? video.playbackRate : 1;
    const from = Math.max(now - LATE_MS, this.floorMs);
    // The window is in audio time: at 8x the video moves 8 times further per loop.
    const to = now + LOOKAHEAD_MS * rate;
    // Start early by the output latency, so the sound reaches the ears on the frame of the action.
    const lat = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
    const plan = this.plan;
    // First sound with t >= from (binary search; the plan is sorted).
    let lo = 0;
    let hi = plan.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (plan[mid]!.t < from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < plan.length && plan[i]!.t <= to; i++) {
      if (this.scheduled.has(i)) continue;
      const s = plan[i]!;
      // Placeholder until start(): a failed sound is not tried again in this pass.
      this.scheduled.set(i, Infinity);
      try {
        const src = ctx.createBufferSource();
        src.buffer = buffers[s.kind];
        src.playbackRate.value = s.rate;
        const g = ctx.createGain();
        g.gain.value = s.gain;
        src.connect(g);
        g.connect(master);
        src.onended = () => {
          this.pending.delete(i);
          try {
            g.disconnect();
          } catch {
            // Already disconnected.
          }
        };
        const at = Math.max(ctx.currentTime, ctx.currentTime + (s.t - now) / 1000 / rate - lat);
        src.start(at);
        this.scheduled.set(i, at);
        this.pending.set(i, { src, at });
      } catch {
        // WebAudio failed for this sound: skip it.
      }
    }
  }
}

/**
 * Plays the sound plan with the video. `on` false or no video = no scheduling.
 * Returns `unlock`: call it in the play click or key handler (Safari needs the gesture).
 */
export function useActionSounds(video: HTMLVideoElement | null, plan: readonly Sound[], on: boolean): () => void {
  const ref = useRef<SoundScheduler | null>(null);
  const latest = useRef({ plan, on });
  latest.current = { plan, on };
  useEffect(() => {
    if (!video) return;
    const s = new SoundScheduler(video);
    s.setPlan(latest.current.plan);
    s.setOn(latest.current.on);
    ref.current = s;
    return () => {
      s.dispose();
      ref.current = null;
    };
  }, [video]);
  useEffect(() => ref.current?.setPlan(plan), [plan]);
  useEffect(() => ref.current?.setOn(on), [on]);
  return useCallback(() => {
    if (latest.current.on) ref.current?.unlock();
  }, []);
}

export const SOUNDS_KEY = "lookhere.sounds";

/** The saved "Action sounds" setting. On by default; bad data or blocked storage gives the default. */
export function readSoundsOn(): boolean {
  try {
    return window.localStorage.getItem(SOUNDS_KEY) !== "false";
  } catch {
    return true;
  }
}

function writeSoundsOn(on: boolean) {
  try {
    window.localStorage.setItem(SOUNDS_KEY, String(on));
  } catch {
    // Storage is blocked or full: the setting lives for this page only.
  }
}

/** "Action sounds" setting, saved per viewer. Written only on a change by the viewer. */
export function useSoundsOn(): [boolean, (on: boolean) => void] {
  const [on, setOnState] = useState(readSoundsOn);
  const setOn = useCallback((v: boolean) => {
    setOnState(v);
    writeSoundsOn(v);
  }, []);
  return [on, setOn];
}
