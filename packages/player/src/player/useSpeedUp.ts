import { useEffect } from "react";
import type { Playhead } from "./usePlayhead";
import { segmentAt, type SpeedSegment } from "./speed";

/**
 * Plays the speed-up segments fast. When `on` and playing inside a segment, the playhead boost is the
 * segment rate (effective rate = user rate x rate, capped). Outside, paused or off: boost 1.
 * Returns the active segment (for the badge), or undefined.
 */
export function useSpeedUp(
  playhead: Pick<Playhead, "t" | "playing" | "boost" | "setBoost">,
  segments: SpeedSegment[],
  on: boolean,
): SpeedSegment | undefined {
  const { t, playing, boost: current, setBoost } = playhead;
  const active = on && playing ? segmentAt(segments, t) : undefined;
  const boost = active?.rate ?? 1;
  // Also re-applies the boost when native controls reset it.
  useEffect(() => {
    if (current !== boost) setBoost(boost);
  }, [current, boost, setBoost]);
  return active;
}
