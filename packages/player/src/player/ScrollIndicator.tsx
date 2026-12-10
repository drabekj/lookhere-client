import { useReducedMotion } from "./Cursor";
import { scrollAt, type ScrollGesture } from "./scrollTrack";

/** Thumb length as a share of the track. */
const THUMB = 0.3;

/**
 * A quiet scroll hint at the video edge while the agent scrolls: a thin track with a short thumb
 * that slides in the scroll direction. Right edge for vertical scroll, bottom edge for horizontal.
 * It is a frame element (like the captions), so it keeps its size and place when zoomed.
 */
export function ScrollIndicator({ gestures, t }: { gestures: readonly ScrollGesture[]; t: number }) {
  const reduced = useReducedMotion();
  const s = scrollAt(gestures, t, reduced);
  if (!s) return null;
  // Down (or right) moves from the start end to the far end. Up (or left) moves back. A pulse sits in the middle.
  const at = (s.dir === -1 ? 1 - s.progress : s.progress) * (1 - THUMB) * 100;
  const vertical = s.axis === "y";
  return (
    <div
      data-testid="scroll-indicator"
      data-axis={s.axis}
      data-dir={s.dir === 1 ? "forward" : s.dir === -1 ? "back" : "none"}
      aria-hidden="true"
      className={
        vertical
          ? "pointer-events-none absolute top-1/2 right-2 h-[28%] min-h-12 w-1 -translate-y-1/2"
          : "pointer-events-none absolute bottom-2 left-1/2 h-1 w-[28%] min-w-12 -translate-x-1/2"
      }
      style={{ opacity: s.opacity }}
    >
      {/* Track: dark stage scrim with a hairline, so it reads on light and dark pages. */}
      <div className="bg-stage-scrim ring-stage-line absolute inset-0 rounded-full ring-1" />
      <div
        data-slot="scroll-thumb"
        className="bg-stage-foreground absolute rounded-full"
        style={vertical ? { left: 0, right: 0, top: `${at}%`, height: `${THUMB * 100}%` } : { top: 0, bottom: 0, left: `${at}%`, width: `${THUMB * 100}%` }}
      />
    </div>
  );
}
