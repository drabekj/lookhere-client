import { MAX_RATE } from "./speed";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export type Playhead = {
  /** Current time in ms. Updates through requestAnimationFrame while playing. */
  t: number;
  playing: boolean;
  /** Duration in ms. */
  duration: number;
  seek(ms: number): void;
  toggle(): void;
  play(): void;
  pause(): void;
  /** The user rate (rate menu). The speed-up never changes it. */
  rate: number;
  setRate(r: number): void;
  /** Extra factor on top of the user rate (speed-up segments). 1 = none. */
  boost: number;
  /** Effective rate = min(MAX_RATE, rate x boost). */
  setBoost(b: number): void;
};

/**
 * The play head of a recording. It follows the `<video>` in `videoRef` when there is one.
 * With no video (the recording crashed before the first frame), a clock of
 * `fallbackDurationMs` runs instead, so the timeline and the steps still work.
 */
export function usePlayhead(videoRef: RefObject<HTMLVideoElement | null>, fallbackDurationMs = 0): Playhead {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRateState] = useState(1);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const tRef = useRef(0);
  const rateRef = useRef(1);
  const [boost, setBoostState] = useState(1);
  const boostRef = useRef(1);
  // The rate this hook last put on the element, to tell our own ratechange events apart.
  const effective = useCallback(() => Math.min(MAX_RATE, rateRef.current * boostRef.current), []);

  const duration = el && videoDuration !== null ? videoDuration : fallbackDurationMs;
  const durationRef = useRef(duration);
  durationRef.current = duration;

  // Pick up the element when it mounts or unmounts (cheap: one compare per commit).
  useLayoutEffect(() => {
    if (videoRef.current !== el) setEl(videoRef.current);
  });

  const update = useCallback((ms: number) => {
    tRef.current = ms;
    setT(ms);
  }, []);

  // Video mode: mirror the element's state.
  useEffect(() => {
    if (!el) {
      setVideoDuration(null);
      return;
    }
    const readDuration = () => {
      const d = el.duration;
      setVideoDuration(Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : null);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => update(el.currentTime * 1000);
    const onRate = () => {
      // Our own change (user rate x boost): keep the user rate as it is.
      if (Math.abs(el.playbackRate - effective()) < 1e-6) return;
      // Someone else changed it (native controls): that is the new user rate, no boost.
      rateRef.current = el.playbackRate;
      boostRef.current = 1;
      setRateState(el.playbackRate);
      setBoostState(1);
    };
    readDuration();
    el.playbackRate = effective();
    el.addEventListener("loadedmetadata", readDuration);
    el.addEventListener("durationchange", readDuration);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    el.addEventListener("seeked", onTime);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("ratechange", onRate);
    return () => {
      el.removeEventListener("loadedmetadata", readDuration);
      el.removeEventListener("durationchange", readDuration);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
      el.removeEventListener("seeked", onTime);
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("ratechange", onRate);
    };
  }, [el, update, effective]);

  // While playing: read the video time (or advance the clock) once per frame.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    // Set on the first tick: the rAF time can be earlier than performance.now() at schedule time.
    let last: number | null = null;
    const tick = (now: number) => {
      last ??= now;
      if (el) {
        update(el.currentTime * 1000);
      } else {
        const next = tRef.current + (now - last) * effective();
        if (next >= durationRef.current) {
          update(durationRef.current);
          setPlaying(false);
          return;
        }
        update(next);
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, el, update, effective]);

  const seek = useCallback(
    (ms: number) => {
      const clamped = Math.max(0, Math.min(ms, durationRef.current));
      if (el) el.currentTime = clamped / 1000;
      update(clamped);
    },
    [el, update],
  );

  const play = useCallback(() => {
    if (tRef.current >= durationRef.current - 1) seek(0);
    if (el) {
      void el.play()?.catch(() => setPlaying(false));
    } else if (durationRef.current > 0) {
      setPlaying(true);
    }
  }, [el, seek]);

  const pause = useCallback(() => {
    if (el) el.pause();
    else setPlaying(false);
  }, [el]);

  const toggle = useCallback(() => {
    const isPlaying = el ? !el.paused : playing;
    if (isPlaying) pause();
    else play();
  }, [el, playing, play, pause]);

  const setRate = useCallback(
    (r: number) => {
      rateRef.current = r;
      setRateState(r);
      if (el) el.playbackRate = effective();
    },
    [el, effective],
  );

  const setBoost = useCallback(
    (b: number) => {
      if (b === boostRef.current) return;
      boostRef.current = b;
      setBoostState(b);
      if (el) el.playbackRate = effective();
    },
    [el, effective],
  );

  return { t, playing, duration, seek, toggle, play, pause, rate, setRate, boost, setBoost };
}
