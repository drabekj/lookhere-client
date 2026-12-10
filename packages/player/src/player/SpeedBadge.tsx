import { FastForward } from "lucide-react";
import type { SpeedSegment } from "./speed";

/**
 * "4x" on the video top-right while a sped-up part plays. A small dark chip:
 * the player made this choice, it is not evidence. The reason is in the label for screen readers and in the hover title.
 */
export function SpeedBadge({ segment }: { segment?: SpeedSegment }) {
  if (!segment) return null;
  const shown = segment.rate;
  return (
    <div
      role="status"
      aria-label={`Playing ${shown}x: ${segment.reason}`}
      title={`Plays ${shown}x: ${segment.reason}`}
      data-testid="speed-badge"
      className="text-stage-foreground ring-stage-line pointer-events-none absolute top-2.5 right-2.5 z-10 flex items-center gap-1 rounded-xs bg-stage-scrim py-0.5 pr-2 pl-1.5 font-mono text-[11px] leading-4 font-medium tabular-nums ring-1 animate-in fade-in-0 duration-150"
    >
      <FastForward className="text-stage-foreground size-3 fill-current" aria-hidden />
      {shown}x
    </div>
  );
}
