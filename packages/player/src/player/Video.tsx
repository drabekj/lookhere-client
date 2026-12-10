import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { Maximize2, Minimize2, VideoOff } from "lucide-react";
import type { Annotation } from "@lookhere/format/browser";
import type { AuthorInfo } from "@/ui/author-chip";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { Overlay } from "./Overlay";
import { Cursor } from "./Cursor";
import type { CursorTrack } from "./cursorPath";
import { NO_PAN, ZOOMS, nextZoom, panBy, toggleFullscreen, zoomTransform, type Pan } from "./zoom";

/** Zoom and fullscreen state of the video. Lives in the player so the `f` and `z` keys reach it. */
export type VideoView = {
  stageRef: RefObject<HTMLDivElement | null>;
  zoom: number;
  setZoom(z: number): void;
  cycleZoom(): void;
  fullscreen: boolean;
  toggleFullscreen(): void;
};

export function useVideoView(): VideoView {
  const stageRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(!!stageRef.current && document.fullscreenElement === stageRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const cycleZoom = useCallback(() => setZoom(nextZoom), []);
  const toggle = useCallback(() => toggleFullscreen(stageRef.current), []);
  return { stageRef, zoom, setZoom, cycleZoom, fullscreen, toggleFullscreen: toggle };
}

type VideoProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Video URL. Undefined = no video was recorded. */
  src?: string;
  /** Poster image URL, shown until the first play or seek. */
  poster?: string;
  width: number;
  height: number;
  t: number;
  annotations: Annotation[];
  /** Who wrote an annotation (agent or human), for its author chip. */
  authorOf?: (author: string) => AuthorInfo;
  onToggle(): void;
  /** The video file failed to load. */
  onError(): void;
  view: VideoView;
  /** True when blur is burned into the video (no CSS blur on top). */
  blurred?: boolean;
  /** Caption line. Outside the zoom box, so it keeps its size and place when zoomed or fullscreen. */
  captions?: ReactNode;
  /** Intro card over the video at the start. Outside the zoom box, like the captions. */
  intro?: ReactNode;
  /** True while the intro cover is opaque: the video is hidden too, so no edge pixel shows around the cover. */
  covered?: boolean;
  /** Scroll hint at the frame edge. Outside the zoom box, like the captions. */
  scroll?: ReactNode;
  /** Small status badge in the top-right corner (the speed badge). Outside the zoom box and the captions. */
  badge?: ReactNode;
  /** The agent cursor and click highlights. Missing = off (the Actions toggle). In the zoom box, under the annotations. */
  cursor?: CursorTrack;
};

/** A drag shorter than this (px) is a click (play or pause). */
const DRAG_PX = 3;

/**
 * The video with its overlay, fitted into the free space at the video's own aspect ratio.
 * Zoom scales one box that holds both the video and the overlay, so shapes stay on their pixels.
 * When zoomed, drag pans.
 */
export function Video({
  videoRef,
  src,
  poster,
  width,
  height,
  t,
  annotations,
  authorOf,
  onToggle,
  onError,
  view,
  blurred,
  captions,
  intro,
  covered,
  scroll,
  badge,
  cursor,
}: VideoProps) {
  const { stageRef, zoom, fullscreen } = view;
  const frameRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState<Pan>(NO_PAN);
  const [panZoom, setPanZoom] = useState(zoom);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; pan: Pan; moved: boolean } | null>(null);
  const skipClick = useRef(false);
  const zoomed = zoom > 1;

  // A new zoom step starts centered.
  if (panZoom !== zoom) {
    setPanZoom(zoom);
    setPan(NO_PAN);
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    skipClick.current = false;
    if (!zoomed || e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, pan, moved: false };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) > DRAG_PX || Math.abs(dy) > DRAG_PX) d.moved = true;
    const r = frameRef.current?.getBoundingClientRect();
    setPan(panBy(d.pan, dx, dy, r?.width ?? 0, r?.height ?? 0, zoom));
  };
  const onPointerUp = () => {
    if (drag.current?.moved) skipClick.current = true;
    drag.current = null;
    setDragging(false);
  };
  const onVideoClick = () => {
    if (skipClick.current) {
      skipClick.current = false;
      return;
    }
    onToggle();
  };

  return (
    <div
      ref={stageRef}
      data-testid="video-stage"
      className="group/stage bg-stage relative flex min-h-0 flex-1 items-center justify-center rounded-t-xl p-3 pb-1 [container-type:size] [&:fullscreen]:rounded-none [&:fullscreen]:p-3"
    >
      <div
        ref={frameRef}
        className="ring-stage-line relative overflow-hidden rounded-md ring-1"
        style={{
          aspectRatio: `${width} / ${height}`,
          width: `min(100cqw, calc(100cqh * ${width / height}))`,
        }}
      >
        <div
          data-testid="video-zoom"
          className={cn("relative size-full", zoomed && ["touch-none", dragging ? "cursor-grabbing" : "cursor-grab"])}
          style={{ transform: zoomTransform(zoom, pan), transition: dragging ? undefined : "transform 150ms ease-out" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          // On this box, not the <video>: pointer capture sends the click here when zoomed.
          onClick={src ? onVideoClick : undefined}
        >
          {src ? (
            <video
              ref={videoRef}
              src={src}
              poster={poster}
              preload="auto"
              playsInline
              onError={onError}
              className={cn("bg-stage block size-full object-contain", !zoomed && "cursor-pointer", covered && "invisible")}
            />
          ) : (
            <NoVideo />
          )}
          {cursor && <Cursor track={cursor} t={t} width={width} height={height} />}
          <Overlay annotations={annotations} t={t} width={width} height={height} authorOf={authorOf} blurred={blurred} />
        </div>
        {scroll}
        {intro}
        {badge}
        {captions}
      </div>
      {src && <VideoControls view={view} visible={zoomed || fullscreen} />}
    </div>
  );
}

const ZOOM_LABELS: Record<number, string> = { 1: "Fit", 1.5: "Zoom 1.5x", 2: "Zoom 2x" };

/** Zoom steps and fullscreen, in the stage corner. Shown on hover, focus, or while zoomed. */
function VideoControls({ view, visible }: { view: VideoView; visible: boolean }) {
  const { zoom, setZoom, fullscreen, toggleFullscreen: toggle } = view;
  const label = fullscreen ? "Exit fullscreen" : "Fullscreen";
  return (
    <div
      className={cn(
        "text-stage-foreground ring-stage-line absolute right-5 bottom-3 flex items-center gap-0.5 rounded-md bg-stage-scrim p-0.5 ring-1 transition-opacity duration-150",
        "opacity-0 group-hover/stage:opacity-100 focus-within:opacity-100",
        visible && "opacity-100",
      )}
    >
      <ToggleGroup
        type="single"
        value={String(zoom)}
        onValueChange={(v) => v && setZoom(Number(v))}
        aria-label="Video zoom"
        className="gap-0.5"
      >
        {ZOOMS.map((z) => (
          <ToggleGroupItem
            key={z}
            value={String(z)}
            aria-label={ZOOM_LABELS[z]}
            title={`${ZOOM_LABELS[z]} (Z)`}
            className="text-stage-muted hover:text-stage-foreground data-[state=on]:bg-stage-raised data-[state=on]:text-stage-foreground focus-visible:ring-stage-accent/50 h-7 min-w-0 flex-none rounded-xs px-2 font-mono text-xs first:rounded-xs last:rounded-xs hover:bg-transparent"
          >
            {z === 1 ? "Fit" : `${z}x`}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="text-stage-foreground hover:bg-stage-raised hover:text-stage-foreground dark:hover:bg-stage-raised focus-visible:ring-stage-accent/50 size-7 rounded-xs"
            onClick={toggle}
            aria-label={label}
          >
            {fullscreen ? <Minimize2 /> : <Maximize2 />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{label} (F)</TooltipContent>
      </Tooltip>
    </div>
  );
}

function NoVideo() {
  return (
    <div className="bg-stage text-stage-muted flex size-full flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="bg-stage-raised flex size-11 items-center justify-center rounded-full">
        <VideoOff className="size-5" />
      </div>
      <div>
        <p className="text-stage-foreground text-sm font-medium">No video was recorded</p>
        <p className="mt-1 text-sm">Steps, console and network still work. Use the timeline to move through the steps.</p>
      </div>
    </div>
  );
}
