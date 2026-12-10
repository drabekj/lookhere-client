import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Captions, CaptionsOff, FastForward, Pause, Play, Settings2, Volume2, VolumeX } from "lucide-react";
import type { RecordingEvent, Mark } from "@lookhere/format/browser";
import { Button } from "@/ui/button";
import { Slider } from "@/ui/slider";
import { Toggle } from "@/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { stepLabel } from "./steps";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import type { Playhead } from "./usePlayhead";
import { formatTime } from "./time";
import { segmentAt, timeSavedMs, type SpeedSegment } from "./speed";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

type TimelineProps = Pick<Playhead, "t" | "duration" | "playing" | "toggle" | "seek" | "rate" | "setRate"> & {
  marks: Mark[];
  /** Error-like events (console error, error, failed or >= 400 network). */
  errors: RecordingEvent[];
  /** CC state. Unset = no captions, no button. */
  captionsOn?: boolean;
  setCaptionsOn?(on: boolean): void;
  /** Action captions state. Unset = no actions, no button. */
  actionsOn?: boolean;
  setActionsOn?(on: boolean): void;
  /** Action sounds state. Unset = no sounds in the plan, no checkbox. */
  soundsOn?: boolean;
  setSoundsOn?(on: boolean): void;
  /** Narration sound state. Unset = no narration audio, no button. */
  narrationOn?: boolean;
  setNarrationOn?(on: boolean): void;
  /** Parts that play fast (see speed.ts). Empty or unset = no band, no toggle. */
  speed?: SpeedSegment[];
  /** "Speed up quiet parts" state. */
  speedOn?: boolean;
  setSpeedOn?(on: boolean): void;
  className?: string;
};

/** Play button, time, chapter scrubber and speed. Re-renders every frame while playing; the segment layers do not. */
export function Timeline({
  t,
  duration,
  playing,
  toggle,
  seek,
  rate,
  setRate,
  marks,
  errors,
  captionsOn,
  setCaptionsOn,
  actionsOn,
  setActionsOn,
  soundsOn,
  setSoundsOn,
  narrationOn,
  setNarrationOn,
  speed = NO_SPEED,
  speedOn,
  setSpeedOn,
  className,
}: TimelineProps) {
  const segments = useMemo(() => buildSegments(marks, duration), [marks, duration]);
  const active = activeSegment(segments, t);
  const savedMs = useMemo(() => timeSavedMs(speed), [speed]);
  const played = duration > 0 ? Math.min(100, Math.max(0, (t / duration) * 100)) : 0;
  return (
    <div className={cn("text-stage-foreground flex items-center gap-2", className)} data-testid="timeline">
      <Button variant="ghost" size="icon" className={STAGE_BUTTON} onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
        {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
      </Button>
      <span className="text-stage-muted w-[5.5rem] shrink-0 font-mono text-xs tabular-nums">
        <span className="text-stage-foreground">{formatTime(t)}</span> / {formatTime(duration)}
      </span>

      <div className="group/bar relative h-10 min-w-0 flex-1" data-chapters={segments.length}>
        <SegmentBar segments={segments} duration={duration} active={active} tone="base" />
        {speedOn !== false && <SpeedBand speed={speed} duration={duration} tone="base" />}
        {/* The played copy of the bar, clipped at the play head: only this style changes per frame. */}
        <div className="pointer-events-none absolute inset-0" data-played="" style={{ clipPath: `inset(0 ${100 - played}% 0 0)` }}>
          <SegmentBar segments={segments} duration={duration} active={active} tone="fill" />
          {speedOn !== false && <SpeedBand speed={speed} duration={duration} tone="fill" />}
        </div>
        <Slider
          aria-label="Play head"
          data-lookhere-scrubber=""
          className={SCRUBBER}
          min={0}
          max={Math.max(duration, 1)}
          step={1}
          value={[Math.min(t, duration)]}
          onValueChange={([v]) => v !== undefined && seek(v)}
          disabled={duration <= 0}
        />
        <ChapterHover segments={segments} duration={duration} speed={speedOn !== false ? speed : NO_SPEED} />
        <StepNumbers segments={segments} duration={duration} active={active} seek={seek} />
        <ErrorDots errors={errors} duration={duration} seek={seek} />
      </div>

      {narrationOn !== undefined && setNarrationOn && (
        <MediaToggle label="Narration" hint={narrationOn ? "Mute narration" : "Play narration"} on={narrationOn} set={setNarrationOn}>
          {narrationOn ? <Volume2 /> : <VolumeX />}
        </MediaToggle>
      )}
      {captionsOn !== undefined && setCaptionsOn && (
        <MediaToggle label="Captions" hint={`${captionsOn ? "Hide" : "Show"} captions (C)`} on={captionsOn} set={setCaptionsOn}>
          {captionsOn ? <Captions /> : <CaptionsOff />}
        </MediaToggle>
      )}
      <PlaybackSettings
        rate={rate}
        setRate={setRate}
        speedOn={speed.length > 0 && setSpeedOn ? speedOn : undefined}
        setSpeedOn={setSpeedOn}
        savedMs={savedMs}
        actionsOn={setActionsOn ? actionsOn : undefined}
        setActionsOn={setActionsOn}
        soundsOn={setSoundsOn ? soundsOn : undefined}
        setSoundsOn={setSoundsOn}
      />
    </div>
  );
}

/** Ghost icon button on the dark stage: 32 px, light ink, raised fill on hover. */
const STAGE_BUTTON = cn(
  "text-stage-foreground size-8 hover:bg-stage-raised hover:text-stage-foreground dark:hover:bg-stage-raised",
  "focus-visible:ring-stage-accent/50 transition-colors duration-150",
);

/** The Radix slider stays for drag, click and keyboard; its own track is hidden, the segments draw the bar. */
const SCRUBBER = cn(
  "absolute inset-0 h-full cursor-pointer",
  "[&_[data-slot=slider-track]]:bg-transparent [&_[data-slot=slider-range]]:bg-transparent",
  // The play head: a solid stage-accent dot with a 2px stage edge. No halo, no hover growth.
  "[&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-0 [&_[data-slot=slider-thumb]]:shadow-none",
  "[&_[data-slot=slider-thumb]]:bg-stage-accent [&_[data-slot=slider-thumb]]:ring-2 [&_[data-slot=slider-thumb]]:ring-stage",
  "[&_[data-slot=slider-thumb]:focus-visible]:outline-2 [&_[data-slot=slider-thumb]:focus-visible]:outline-offset-2 [&_[data-slot=slider-thumb]:focus-visible]:outline-stage-accent",
);

/** One chapter of the bar. `step` 0 = the part before the first mark (no number). */
export type Segment = { key: string; step: number; startMs: number; endMs: number; mark?: Mark };

/** Splits [0, duration] at each mark. Marks are sorted and clamped; a mark at 0 leaves no lead-in segment. */
export function buildSegments(marks: Mark[], duration: number): Segment[] {
  const end = Math.max(duration, 0);
  const sorted = [...marks].sort((a, b) => a.atMs - b.atMs);
  const out: Segment[] = [];
  const first = sorted[0] ? Math.min(Math.max(sorted[0].atMs, 0), end) : end;
  if (first > 0 || sorted.length === 0) out.push({ key: "lead", step: 0, startMs: 0, endMs: first });
  sorted.forEach((m, i) => {
    const next = sorted[i + 1];
    const startMs = Math.min(Math.max(m.atMs, 0), end);
    const endMs = next ? Math.min(Math.max(next.atMs, startMs), end) : end;
    out.push({ key: m.id, step: i + 1, startMs, endMs, mark: m });
  });
  return out;
}

/**
 * Index of the segment that holds `t` (the last one that starts at or before it).
 * Zero-width segments (same-time marks, marks at or after the end) never become active.
 */
export function activeSegment(segments: Segment[], t: number): number {
  let i = 0;
  for (let j = 0; j < segments.length; j++) {
    const s = segments[j]!;
    if (s.startMs <= t && s.endMs > s.startMs) i = j;
  }
  return i;
}

const pct = (ms: number, duration: number) => (duration > 0 ? Math.min(100, Math.max(0, (ms / duration) * 100)) : 0);

/** left + width for a segment, with a 2 px gap before the next one. */
function place(s: Segment, duration: number, last: boolean): CSSProperties {
  const left = pct(s.startMs, duration);
  const width = pct(s.endMs, duration) - left;
  return { left: `${left}%`, width: last ? `${width}%` : `max(0px, calc(${width}% - 2px))` };
}

type BarProps = { segments: Segment[]; duration: number; active: number; tone: "base" | "fill" };

/** The segmented bar, centred in the row. Memoized: changes only with the data or the active step. */
const SegmentBar = memo(function SegmentBar({ segments, duration, active, tone }: BarProps) {
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden data-bar={tone}>
      {segments.map((s, i) => {
        const on = i === active && s.step > 0;
        const lead = s.step === 0;
        return (
          <span
            key={s.key}
            data-segment={s.step}
            data-active={on ? "" : undefined}
            className={cn(
              "absolute top-1/2 -translate-y-1/2 rounded-full transition-[height] duration-150 ease-out motion-reduce:transition-none",
              // Thin and calm; the bar gets thicker on hover. The active step is one notch thicker, the lead-in one thinner.
              on ? "h-1.5 group-hover/bar:h-2" : lead ? "h-0.5 group-hover/bar:h-1" : "h-1 group-hover/bar:h-1.5",
              tone === "fill"
                ? lead
                  ? "bg-stage-accent/60"
                  : "bg-stage-accent"
                : on
                  ? "bg-stage-muted/50"
                  : lead
                    ? "bg-stage-muted/20"
                    : "bg-stage-muted/35",
            )}
            style={place(s, duration, i === segments.length - 1)}
          />
        );
      })}
    </div>
  );
});

type NumbersProps = { segments: Segment[]; duration: number; active: number; seek(ms: number): void };

/**
 * Step numbers above the bar, at the left of each segment. Each segment is a size container:
 * in a too narrow segment the number is only hidden visually (it stays in the tab order and the
 * a11y tree, and shows on keyboard focus). A click jumps to the step start.
 */
const StepNumbers = memo(function StepNumbers({ segments, duration, active, seek }: NumbersProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 h-[15px]">
      {segments.map((s, i) =>
        s.step === 0 ? null : (
          <div key={s.key} className="@container absolute inset-y-0" style={place(s, duration, i === segments.length - 1)}>
            <button
              type="button"
              data-tick="mark"
              aria-label={`Step ${s.step} at ${formatTime(s.startMs)}: ${stepLabel(s.mark!.label, s.step)}`}
              onClick={(e) => seekAndBlur(e, seek, s.startMs)}
              className={cn(
                "pointer-events-none block cursor-pointer rounded-xs px-0.5 font-mono text-[11px] leading-[15px] font-medium tabular-nums opacity-0 outline-none",
                "@[1.25rem]:pointer-events-auto @[1.25rem]:opacity-100 focus-visible:opacity-100 focus-visible:bg-stage-raised",
                "focus-visible:ring-stage-accent/50 hover:text-stage-foreground transition-colors duration-150 focus-visible:ring-2",
                i === active ? "text-stage-accent" : "text-stage-muted",
              )}
            >
              {s.step}
            </button>
          </div>
        ),
      )}
    </div>
  );
});

/**
 * "Step N: label" tooltip for the segment under the pointer. It listens on the timeline row, so
 * the slider keeps every pointer event (drag still works); the hover only re-renders this part.
 */
type HoverProps = { segments: Segment[]; duration: number; speed: SpeedSegment[] };

const ChapterHover = memo(function ChapterHover({ segments, duration, speed }: HoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(-1);
  // The sped-up part under the pointer, if any.
  const [fast, setFast] = useState<SpeedSegment | undefined>(undefined);
  useEffect(() => {
    const row = ref.current?.parentElement;
    if (!row) return;
    const move = (e: PointerEvent) => {
      const r = row.getBoundingClientRect();
      const off = () => {
        setHover(-1);
        setFast(undefined);
      };
      if (r.width <= 0 || duration <= 0) return off();
      // One tooltip at a time: the error dots (below the bar centre) have their own.
      const onDot = e.target instanceof Element && e.target.closest("[data-tick=error]");
      if (onDot || e.clientY > r.top + r.height / 2) return off();
      const ms = ((e.clientX - r.left) / r.width) * duration;
      if (ms < 0 || ms > duration) return off();
      const i = activeSegment(segments, ms);
      const f = segmentAt(speed, ms);
      // The lead-in part (no step) gets a tooltip only for its sped-up parts.
      setHover(segments[i]?.step || f ? i : -1);
      setFast(f);
    };
    const leave = () => {
      setHover(-1);
      setFast(undefined);
    };
    row.addEventListener("pointermove", move);
    row.addEventListener("pointerleave", leave);
    return () => {
      row.removeEventListener("pointermove", move);
      row.removeEventListener("pointerleave", leave);
    };
  }, [segments, duration, speed]);
  const s = hover >= 0 ? segments[hover] : undefined;
  return (
    <Tooltip open={!!s}>
      <TooltipTrigger asChild>
        <div
          ref={ref}
          aria-hidden
          className="pointer-events-none absolute top-0 h-[calc(50%-4px)]"
          style={s ? place(s, duration, hover === segments.length - 1) : { left: 0, width: 0 }}
        />
      </TooltipTrigger>
      {s && (s.mark || fast) && (
        <TooltipContent side="top" className="max-w-sm" data-testid="chapter-tooltip">
          {s.mark && (
            <span className="block">
              <span>
                Step {s.step}: {stepLabel(s.mark.label, s.step)}
              </span>
              <span className="ml-2 font-mono opacity-70">{formatTime(s.startMs)}</span>
            </span>
          )}
          {fast && (
            <span className="flex items-center gap-1 opacity-80" data-testid="speed-tooltip">
              <FastForward className="size-3 fill-current" aria-hidden />
              Plays {fast.rate}x: {fast.reason}
            </span>
          )}
        </TooltipContent>
      )}
    </Tooltip>
  );
});

const NO_SPEED: SpeedSegment[] = [];

/**
 * Hatch for the sped-up parts: thin diagonal lines over the bar, quiet on the unplayed track and
 * dark on the played part. Not an error color: it only says "this part plays fast".
 */
const HATCH = {
  base: "repeating-linear-gradient(135deg, color-mix(in oklab, var(--stage-muted) 40%, transparent) 0 1.5px, transparent 1.5px 4px)",
  fill: "repeating-linear-gradient(135deg, color-mix(in oklab, var(--stage) 45%, transparent) 0 1.5px, transparent 1.5px 4px)",
};

type BandProps = { speed: SpeedSegment[]; duration: number; tone: "base" | "fill" };

/** The sped-up parts as a hatched band on the bar. Memoized: changes only with the data. */
const SpeedBand = memo(function SpeedBand({ speed, duration, tone }: BandProps) {
  if (speed.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden data-speed-band={tone}>
      {speed.map((f) => {
        const left = pct(f.fromMs, duration);
        return (
          <span
            key={f.fromMs}
            data-speed={`${f.fromMs}-${f.toMs}`}
            className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full transition-[height] duration-150 ease-out group-hover/bar:h-2 motion-reduce:transition-none"
            style={{ left: `${left}%`, width: `${pct(f.toMs, duration) - left}%`, backgroundImage: HATCH[tone] }}
          />
        );
      })}
    </div>
  );
});

type SettingsProps = Pick<
  TimelineProps,
  "rate" | "setRate" | "speedOn" | "setSpeedOn" | "actionsOn" | "setActionsOn" | "soundsOn" | "setSoundsOn"
> & {
  savedMs: number;
};

/**
 * One gear for the rare playback settings: speed, "Speed up quiet parts" (B) and
 * "Show actions and cursor" (A) and "Action sounds". The rate shows next to the gear when it is not 1x.
 */
function PlaybackSettings({
  rate,
  setRate,
  speedOn,
  setSpeedOn,
  actionsOn,
  setActionsOn,
  soundsOn,
  setSoundsOn,
  savedMs,
}: SettingsProps) {
  const hintId = useId();
  const quiet = speedOn !== undefined && setSpeedOn;
  const actions = actionsOn !== undefined && setActionsOn;
  const sounds = soundsOn !== undefined && setSoundsOn;
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={cn(STAGE_BUTTON, rate !== 1 && "w-auto gap-1 px-2")}
              aria-label="Playback settings"
            >
              <Settings2 className="size-4" />
              {rate !== 1 && (
                <span className="font-mono text-xs tabular-nums" data-testid="rate">
                  {rate}x
                </span>
              )}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">Playback settings</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuLabel>Speed</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={String(rate)} onValueChange={(v) => setRate(Number(v))}>
          {RATES.map((r) => (
            <DropdownMenuRadioItem key={r} value={String(r)} className="font-mono text-xs">
              {r}x
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {(quiet || actions || sounds) && <DropdownMenuSeparator />}
        {quiet && (
          <DropdownMenuCheckboxItem
            checked={speedOn}
            onCheckedChange={(v) => setSpeedOn?.(v === true)}
            aria-label="Speed up quiet parts"
            aria-describedby={hintId}
            aria-keyshortcuts="B"
          >
            <span className="flex flex-col">
              <span>Speed up quiet parts</span>
              <span id={hintId} className="text-muted-foreground text-xs">
                Saves {formatTime(savedMs)}
              </span>
            </span>
            <DropdownMenuShortcut aria-hidden>B</DropdownMenuShortcut>
          </DropdownMenuCheckboxItem>
        )}
        {actions && (
          <DropdownMenuCheckboxItem
            checked={actionsOn}
            onCheckedChange={(v) => setActionsOn?.(v === true)}
            aria-keyshortcuts="A"
          >
            Show actions and cursor
            <DropdownMenuShortcut aria-hidden>A</DropdownMenuShortcut>
          </DropdownMenuCheckboxItem>
        )}
        {sounds && (
          <DropdownMenuCheckboxItem checked={soundsOn} onCheckedChange={(v) => setSoundsOn?.(v === true)}>
            Action sounds
          </DropdownMenuCheckboxItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type DotsProps = { errors: RecordingEvent[]; duration: number; seek(ms: number): void };

/** Small error dots under the bar. Close errors share one dot. Memoized: changes only with the data. */
const ErrorDots = memo(function ErrorDots({ errors, duration, seek }: DotsProps) {
  const clusters = useMemo(() => clusterByTime(errors, duration / 150), [errors, duration]);
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[calc(50%-6px)]">
      {clusters.map((group) => {
        const at = group[0]!.t;
        return (
          <Tooltip key={at}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`${group.length === 1 ? "Error" : `${group.length} errors`} at ${formatTime(at)}`}
                data-tick="error"
                onClick={(e) => seekAndBlur(e, seek, at)}
                className="group focus-visible:ring-stage-foreground pointer-events-auto absolute top-0 flex h-3 w-3 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2"
                style={{ left: `${pct(at, duration)}%` }}
              >
                <span className="bg-destructive size-1.5 rounded-full transition-transform duration-150 group-hover:scale-150 group-focus-visible:scale-150 motion-reduce:transition-none" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-sm">
              <ul className="flex flex-col gap-0.5">
                {group.slice(0, 3).map((e, i) => (
                  <li key={i}>
                    <span className="font-mono opacity-70">{formatTime(e.t)}</span>
                    <span className="ml-2">{errorLabel(e)}</span>
                  </li>
                ))}
                {group.length > 3 && <li className="opacity-70">and {group.length - 3} more</li>}
              </ul>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
});

/** A mouse click leaves focus on the button; drop it so Space plays instead of clicking it again. */
function seekAndBlur(e: MouseEvent<HTMLButtonElement>, seek: (ms: number) => void, ms: number) {
  seek(ms);
  if (e.detail > 0) e.currentTarget.blur();
}

type MediaToggleProps = { label: string; hint: ReactNode; on: boolean; set(on: boolean): void; children: ReactNode };

/** An on/off ghost icon button on the stage, next to the settings menu (captions, narration). On = raised fill and light ink; off = muted ink. */
function MediaToggle({ label, hint, on, set, children }: MediaToggleProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toggle
          size="sm"
          aria-label={label}
          pressed={on}
          onPressedChange={set}
          className="text-stage-muted hover:text-stage-foreground hover:bg-stage-raised data-[state=on]:text-stage-foreground focus-visible:ring-stage-accent/50 size-8 min-w-8 px-0 transition-colors duration-150 data-[state=on]:bg-stage-raised"
        >
          {children}
        </Toggle>
      </TooltipTrigger>
      <TooltipContent side="top">{hint}</TooltipContent>
    </Tooltip>
  );
}

/** One short line for an error tick tooltip. */
export function errorLabel(e: RecordingEvent): string {
  const cut = (s: string) => (s.length > 120 ? `${s.slice(0, 120)}...` : s);
  switch (e.type) {
    case "network": {
      let path = e.url;
      try {
        const u = new URL(e.url);
        path = u.pathname + u.search;
      } catch {
        /* keep the raw url */
      }
      return cut(`${e.method} ${path} ${e.failed ?? e.status ?? ""}`.trim());
    }
    case "console":
    case "error":
      return cut(e.text);
    default:
      return e.type;
  }
}

/** Groups events that are closer than `gapMs` to the first event of a group, so ticks do not pile up. */
export function clusterByTime<E extends { t: number }>(events: E[], gapMs: number): E[][] {
  const out: E[][] = [];
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    const last = out[out.length - 1];
    if (last && e.t - last[0]!.t <= gapMs) last.push(e);
    else out.push([e]);
  }
  return out;
}
