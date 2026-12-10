import { useEffect } from "react";

/** The audio is moved back to the video time when it is further off than this. */
export const DRIFT_MS = 300;

/**
 * Makes the narration `audio` follow the `video`: play, pause, seek and speed.
 * While playing, it resyncs when the two drift apart by more than DRIFT_MS.
 */
export function useNarration(video: HTMLVideoElement | null, audio: HTMLAudioElement | null): void {
  useEffect(() => {
    if (!video || !audio) return;
    const jump = () => {
      audio.currentTime = video.currentTime;
    };
    const sync = () => {
      if (Math.abs(audio.currentTime - video.currentTime) * 1000 > DRIFT_MS) jump();
    };
    const play = () => {
      // An ended clip restarts from 0 on play(); the narration is over, so leave it.
      if (audio.ended || audio.currentTime >= audio.duration) return;
      void audio.play()?.catch(() => {});
    };
    const onPlay = () => {
      jump();
      audio.playbackRate = video.playbackRate;
      play();
    };
    const onPause = () => audio.pause();
    const onRate = () => {
      audio.playbackRate = video.playbackRate;
    };
    const onTime = () => {
      sync();
      if (!video.paused && audio.paused) play();
    };

    audio.playbackRate = video.playbackRate;
    jump();
    if (!video.paused) play();

    const on: [string, () => void][] = [
      ["play", onPlay],
      ["pause", onPause],
      ["ended", onPause],
      ["waiting", onPause],
      ["seeking", jump],
      ["seeked", jump],
      ["ratechange", onRate],
      ["timeupdate", onTime],
    ];
    for (const [k, f] of on) video.addEventListener(k, f);
    return () => {
      for (const [k, f] of on) video.removeEventListener(k, f);
      audio.pause();
    };
  }, [video, audio]);
}
