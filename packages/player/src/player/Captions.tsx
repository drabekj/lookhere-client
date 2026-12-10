import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { cueAt, parseVtt, type Cue } from "./vtt";

/** Loads and parses the VTT at `url`. Empty until loaded, or when the file fails. */
export function useCues(url: string | undefined): Cue[] {
  const [cues, setCues] = useState<Cue[]>([]);
  useEffect(() => {
    setCues([]);
    if (!url) return;
    let live = true;
    fetch(url)
      .then((r) => r.text())
      .then((text) => live && setCues(parseVtt(text)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [url]);
  return cues;
}

/** Subtitle and action chip sizes, from the stage width (the stage is the size container). */
const SIZES = "[--sub-fs:clamp(13px,1.6cqw,18px)] [--act-fs:clamp(12px,1.35cqw,15px)]";

/**
 * Two lanes on the video. Top: the action lane (what the agent does, centered near the top edge, like a browser URL).
 * Bottom: a fixed subtitle band (what it means, 3 lines). Never in the same place, so the chip never moves the subtitle.
 */
export function CaptionStack({ actions, subtitles }: { actions?: ReactNode; subtitles?: ReactNode }) {
  return (
    <>
      {/* The whole frame, so the page change cue can run along the top edge. Chips place themselves near the top. */}
      <div data-slot="action-slot" className={cn("pointer-events-none absolute inset-0 z-20", SIZES)}>
        {actions}
      </div>
      <div data-testid="caption-stack" className={cn("pointer-events-none absolute inset-x-0 bottom-[6%] z-20 px-[3%]", SIZES)}>
        <div data-slot="subtitle-band" className="flex h-[calc(var(--sub-fs)*4.1+0.5rem)] items-end justify-center px-[5%]">
          {subtitles}
        </div>
      </div>
    </>
  );
}

/** The subtitle line: a dark centered box, max 3 lines. Nothing when no cue shows at `t`. Goes in the `CaptionStack` band. */
export function Captions({ cues, t }: { cues: Cue[]; t: number }) {
  const cue = cueAt(cues, t);
  if (!cue) return null;
  return (
    <p
      data-testid="captions"
      aria-live="polite"
      className="text-stage-foreground line-clamp-3 max-w-full rounded-md bg-stage-scrim px-3 py-1.5 text-center font-sans text-[length:var(--sub-fs)] leading-snug font-medium whitespace-pre-line"
    >
      {cue.text}
    </p>
  );
}
