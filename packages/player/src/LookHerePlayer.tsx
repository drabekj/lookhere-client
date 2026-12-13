import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { errorEvents, type Recording } from "@lookhere/format/browser";
import { cn } from "@/lib/utils";
import { TooltipProvider } from "@/ui/tooltip";
import { Header } from "./player/Header";
import { Video, useVideoView } from "./player/Video";
import { countFailedRequests, isFirstPartyFailure } from "./panels/network";
import { Timeline } from "./player/Timeline";
import { StoryRail, type EvidenceTab } from "./player/StoryRail";
import { actionCaptions } from "./player/actionCaptions";
import { cursorTrack } from "./player/cursorPath";
import { scrollGestures } from "./player/scrollTrack";
import { ScrollIndicator } from "./player/ScrollIndicator";
import { activeMarkId, stepWindows } from "./player/steps";
import { authorInfo } from "./ui/author-chip";
import { PANEL_TABS, Panels, type PanelScope } from "./panels/Panels";
import { usePlayhead } from "./player/usePlayhead";
import { useShortcuts } from "./player/shortcuts";
import { useTheme, type ThemeChoice } from "./player/useTheme";
import { CaptionStack, Captions, useCues } from "./player/Captions";
import { ActionCaptions } from "./player/ActionChip";
import { typedNavTimeline } from "./player/typedNav";
import { IntroCard, useIntro } from "./player/IntroCard";
import { useNarration } from "./player/useNarration";
import { introProtectMs, speedSegments } from "./player/speed";
import { useSpeedUp } from "./player/useSpeedUp";
import { SpeedBadge } from "./player/SpeedBadge";
import { useDock } from "./player/dock";
import { DockHandle } from "./player/DockHandle";
import { soundPlan } from "./player/soundPlan";
import { useActionSounds, useSoundsOn } from "./player/useActionSounds";
import type { DeepLink } from "./player/deepLink";

export type RecordingMedia = {
  /** Video URL (object URL, data URL or path). Missing = no video was recorded. */
  video?: string;
  /** Narration audio URL, exactly as long as the video. Plays only with the video. */
  audio?: string;
  /** Captions URL (WebVTT text). */
  captions?: string;
  /** True when blur annotations are burned into the video, so the player draws no CSS blur. */
  blurred?: boolean;
  /** Poster image URL: the first real frame, shown before play instead of the blank start. */
  poster?: string;
};

/** What the panel slot gets. `seek` is stable. */
export type PanelView = { t: number; playing: boolean; duration: number; seek(ms: number): void };

/** A Network deep link opens the bottom dock to at least this share of its max (the max is 75% of the stage). */
const DEEP_LINK_DOCK_SHARE = 0.68;
/** Narrow screens (the columns stack): the Network deep link dock height as a share of the window height. */
const NARROW_DEEP_LINK_DOCK_SHARE = 0.5;

/** Panel `t` step while playing. */
const PANEL_STEP_MS = 100;

export type LookHerePlayerProps = {
  recording: Recording;
  media: RecordingMedia;
  /**
   * Evidence dock slot (under the video). Default: the DevTools panels (Actions, Console, Network, Info, Agent).
   * Called only when the view changes: while playing, `t` moves in 100 ms steps, so long
   * lists do not re-render every frame.
   */
  panel?: (view: PanelView) => ReactNode;
  /** Header slot for the "Copy for agent" menu (Task 11). */
  copyForAgent?: ReactNode;
  /** Called when the panel tab changes (shortcuts `1`-`5` or a click; 1-based). */
  onTabChange?: (n: number) => void;
  /** Recording file name or id for the CLI snippets in the Agent tab. Default: see recordingSource. */
  source?: string;
  /** Gives the source when `source` is missing (e.g. a URL the host makes on demand). Called on the first copy, then kept. If it fails, the snippets use the recording id. */
  resolveSource?: () => Promise<string>;
  /** Initial theme. Default: follow the system. */
  theme?: ThemeChoice;
  /**
   * Deep link (`#t=<seconds>&tab=<panel>`, see parseDeepLink): seek to `t`, open the `tab` panel, and on the
   * Network tab open the request nearest to `t`. A new object applies it again (hashchange).
   */
  link?: DeepLink;
};

/** Tail added when the duration comes from event times, so the last event is not at the very end. */
const DATA_TAIL_MS = 500;

/** Duration when the video is missing or says 0: the manifest value, or the last known time in the data. */
export function dataDurationMs(ex: Recording): number {
  let max = 0;
  for (const e of ex.events) max = Math.max(max, e.t);
  for (const m of ex.marks) max = Math.max(max, m.atMs);
  for (const a of ex.annotations) max = Math.max(max, a.toMs);
  return ex.manifest.durationMs >= max ? ex.manifest.durationMs : max + DATA_TAIL_MS;
}

export function LookHerePlayer({ recording, media, panel, copyForAgent, onTabChange, source, resolveSource, theme, link }: LookHerePlayerProps) {
  const { manifest, marks, annotations, events } = recording;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const src = videoFailed ? undefined : media.video;
  const fallbackMs = useMemo(() => dataDurationMs(recording), [recording]);
  const playhead = usePlayhead(videoRef, fallbackMs);
  const { t, playing, duration, seek } = playhead;
  const { dark, toggle: toggleTheme } = useTheme(theme);

  // Narration: a hidden <audio> that follows the video. Needs a video to follow.
  const audioSrc = src ? media.audio : undefined;
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);
  useLayoutEffect(() => {
    if (videoRef.current !== videoEl) setVideoEl(videoRef.current);
  });
  useNarration(videoEl, audioSrc ? audioEl : null);
  const [narrationOn, setNarrationOn] = useState(true);
  useEffect(() => {
    if (audioEl) audioEl.muted = !narrationOn;
  }, [audioEl, narrationOn]);

  const cues = useCues(media.captions);
  const hasCaptions = !!media.captions;
  const [captionsOn, setCaptionsOn] = useState(true);
  const toggleCaptions = useCallback(() => setCaptionsOn((on) => !on), []);
  const [actionsOn, setActionsOn] = useState(true);
  const toggleActions = useCallback(() => setActionsOn((on) => !on), []);
  // Soft click and scroll sounds on the action times, ducked under the voice. Saved per viewer.
  const sounds = useMemo(() => soundPlan(events, cues), [events, cues]);
  const [soundsOn, setSoundsOn] = useSoundsOn();
  // No video = nothing to sync to: no sounds and no checkbox.
  const hasSounds = !!src && sounds.length > 0;
  const unlockSounds = useActionSounds(hasSounds ? videoEl : null, sounds, soundsOn);
  // Play click or key: unlock the audio inside the gesture (Safari), then play or pause.
  const playToggle = playhead.toggle;
  const togglePlay = useCallback(() => {
    unlockSounds();
    playToggle();
  }, [unlockSounds, playToggle]);
  const intro = useIntro(manifest, t, marks, events);

  // The agent cursor and click highlights. The Actions toggle turns them on or off with the captions.
  const { width: videoW, height: videoH } = manifest.env.viewport;
  const cursor = useMemo(() => cursorTrack(events, { width: videoW, height: videoH }), [events, videoW, videoH]);
  // Scroll gestures for the quiet scroll hint at the video edge. Same toggle as the cursor.
  const scrolls = useMemo(() => scrollGestures(events), [events]);

  // Speed up quiet parts: play dull parts fast, never cut them.
  const speed = useMemo(
    () =>
      speedSegments({
        skips: recording.skips ?? [],
        marks,
        events,
        annotations,
        cues,
        introMs: introProtectMs(manifest),
        narration: !!audioSrc,
        quiet: true,
        durationMs: duration,
        cursor,
      }),
    [recording.skips, marks, events, annotations, cues, manifest, audioSrc, duration, cursor],
  );
  const [speedOn, setSpeedOn] = useState(true);
  const toggleSpeed = useCallback(() => setSpeedOn((on) => !on), []);
  const fast = useSpeedUp(playhead, speed, speedOn);

  const authorOf = useCallback((author: string) => authorInfo(author, manifest.author), [manifest.author]);
  // Timeline ticks match the Network badge: third-party request failures are noise.
  const errors = useMemo(
    () => errorEvents(events).filter((e) => e.type !== "network" || isFirstPartyFailure(e, manifest.env.url)),
    [events, manifest.env.url],
  );
  const errorCount = useMemo(() => errors.filter((e) => e.type !== "network").length, [errors]);
  // The whole recording. The Network badge uses the same rule, on the rows of its scope.
  const failedRequests = useMemo(() => countFailedRequests(events, manifest.env.url), [events, manifest.env.url]);
  const markTimes = useMemo(() => marks.map((m) => m.atMs), [marks]);
  const activeId = activeMarkId(marks, t);
  // Action captions on the video, and the rail summary card.
  // A typed URL shows as the address pill (same timeline as its key sounds), not as an "Opened" chip.
  const storyCaps = useMemo(() => actionCaptions(events, manifest.env.url, { typedPill: true }), [events, manifest.env.url]);
  const typedNavs = useMemo(() => typedNavTimeline(events), [events]);
  const hasCursor = cursor.segs.length > 0 || cursor.fields.length > 0;
  const hasActions = storyCaps.length > 0 || typedNavs.length > 0 || hasCursor || scrolls.length > 0;
  const storySummary = useMemo(
    () => ({ title: manifest.title, intro: manifest.intro?.text }),
    [manifest.title, manifest.intro?.text],
  );
  const onVideoError = useCallback(() => setVideoFailed(true), []);
  const [tab, setTabState] = useState(1);
  // Dock size, side and open state (a viewer setting). A custom panel has no side toggle, so it stays
  // at the bottom, and it never collapses.
  const dock = useDock(!!panel);
  const { setOpen: setDockOpen } = dock;
  const hasSteps = marks.length > 0;
  const [scoped, setScoped] = useState(true);
  // In a ref, so setTab (and onEvidence, a StoryRail prop) stay stable when the caller passes a new function.
  const onTabChangeRef = useRef(onTabChange);
  onTabChangeRef.current = onTabChange;
  const setTab = useCallback(
    (n: number) => {
      setTabState(n);
      setDockOpen(true);
      onTabChangeRef.current?.(n);
    },
    [setDockOpen],
  );
  const onEvidence = useCallback(
    (which: EvidenceTab) => {
      // The chip counts are for the active step, so the dock shows that step.
      setScoped(true);
      setTab(PANEL_TABS.indexOf(which) + 1);
    },
    [setTab],
  );
  const setDockCollapsed = useCallback((c: boolean) => setDockOpen(!c), [setDockOpen]);
  // A custom panel never collapses (dock.open is always true for it).
  const collapsed = !dock.open;
  const toggleScope = useCallback(() => setScoped((s) => !s), []);
  const dockId = useId();

  // The dock scope: the active step window, or the time before the first step.
  const windows = useMemo(() => stepWindows(marks), [marks]);
  const activeIndex = windows.findIndex((w) => w.mark.id === activeId);
  const firstMs = windows[0]?.fromMs;
  const activeWindow = windows[activeIndex];
  const scopeFrom = activeWindow ? activeWindow.fromMs : -Infinity;
  const scopeTo = activeWindow ? activeWindow.toMs : (firstMs ?? Infinity);
  const scope = useMemo<PanelScope | undefined>(
    () =>
      hasSteps
        ? { fromMs: scopeFrom, toMs: scopeTo, label: activeIndex >= 0 ? `step ${activeIndex + 1}` : "the intro" }
        : undefined,
    [hasSteps, scopeFrom, scopeTo, activeIndex],
  );

  // Deep link: seek, open the tab, pick the request. One batch, so the Network panel sees the new tab and t.
  const [pick, setPick] = useState<{ ms: number } | undefined>();
  useEffect(() => {
    if (!link) return;
    const { t: ms, tab: id } = link;
    let undo: (() => void) | undefined;
    if (ms !== undefined) {
      seek(ms);
      // On the first commit `seek` may not know the element yet, and before metadata the element can drop
      // the time. So set the element time here too, and again when the metadata loads.
      const el = videoRef.current;
      if (el) {
        const put = () => {
          el.currentTime = Math.min(ms, Number.isFinite(el.duration) ? el.duration * 1000 : ms) / 1000;
        };
        put();
        if (el.readyState < 1) {
          el.addEventListener("loadedmetadata", put, { once: true });
          undo = () => el.removeEventListener("loadedmetadata", put);
        }
      }
    }
    if (id) {
      setScoped(!link.all);
      setTab(PANEL_TABS.indexOf(id) + 1);
      if (id === "network") {
        setPick({ ms: ms ?? 0 });
        // The request list and its detail need room: at the bottom, at least half the stage (not saved).
        // Narrow screens stack the columns and scroll, so there the share is of the window height.
        if (dock.side === "bottom" && !panel) {
          const want = dock.canSide ? dock.max * DEEP_LINK_DOCK_SHARE : window.innerHeight * NARROW_DEEP_LINK_DOCK_SHARE;
          dock.setSize(Math.max(dock.size, want), false);
        }
      }
    }
    return undo;
    // Apply once per new link object (hashchange), not when `seek` changes.
  }, [link]);

  const panelT = playing ? Math.floor(t / PANEL_STEP_MS) * PANEL_STEP_MS : t;
  const panelNode = useMemo(() => {
    const view = { t: panelT, playing, duration, seek };
    return panel ? (
      panel(view)
    ) : (
      <Panels
        recording={recording}
        view={view}
        tab={tab}
        onTabChange={setTab}
        source={source}
        resolveSource={resolveSource}
        scope={scope}
        scoped={scoped}
        onScopedChange={setScoped}
        collapsed={collapsed}
        onCollapsedChange={setDockCollapsed}
        side={dock.side}
        onSideChange={dock.canSide ? dock.setSide : undefined}
        pick={pick}
      />
    );
  }, [panel, panelT, playing, duration, seek, recording, tab, setTab, source, resolveSource, scope, scoped, collapsed, setDockCollapsed, dock.side, dock.canSide, dock.setSide, pick]);
  const { width, height } = manifest.env.viewport;
  const videoView = useVideoView();

  useShortcuts({
    t: playhead.t,
    duration: playhead.duration,
    marks: markTimes,
    seek: playhead.seek,
    toggle: togglePlay,
    pause: playhead.pause,
    setTab,
    fullscreen: src ? videoView.toggleFullscreen : undefined,
    zoom: src ? videoView.cycleZoom : undefined,
    captions: hasCaptions ? toggleCaptions : undefined,
    actions: hasActions ? toggleActions : undefined,
    dock: panel ? undefined : dock.toggleOpen,
    scope: !panel && hasSteps ? toggleScope : undefined,
    speed: speed.length > 0 ? toggleSpeed : undefined,
  });

  // A collapsed dock is only its tab bar: always a strip at the bottom, so the video gets the space.
  const onRight = dock.side === "right" && !collapsed;
  return (
    <TooltipProvider delayDuration={150}>
      <div className="bg-background text-foreground flex h-full min-h-[560px] flex-col">
        <Header
          manifest={manifest}
          durationMs={duration}
          errorCount={errorCount}
          failedRequests={failedRequests}
          dark={dark}
          onToggleTheme={toggleTheme}
          copyForAgent={copyForAgent}
        />
        {/* Under 900px the columns stack and this column scrolls, so the dock is never clipped. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto min-[900px]:flex-row min-[900px]:overflow-visible">
          <StoryRail
            windows={windows}
            comments={recording.comments}
            events={events}
            envUrl={manifest.env.url}
            activeId={activeId}
            seek={seek}
            authorOf={authorOf}
            onEvidence={onEvidence}
            summary={storySummary}
            className="max-h-[min(38vh,300px)] shrink-0 border-b min-[900px]:max-h-none min-[900px]:w-[320px] min-[900px]:border-r min-[900px]:border-b-0"
          />
          {/* The stage: video and dock. The dock has a fixed size; the video takes the rest and keeps its aspect ratio. */}
          <div
            ref={dock.stageRef}
            className={cn("flex min-w-0 flex-1 max-[899px]:shrink-0 min-[900px]:min-h-0", onRight ? "flex-row" : "flex-col")}
          >
            {/* Breathing room around the stage: the page shows around it. */}
            {/* Narrow: as tall as the video needs at full width (plus the controls), at most 60vh. */}
            <div
              className="flex min-w-0 flex-1 flex-col p-3 max-[899px]:h-[min(60vh,calc((100vw_-_1.5rem)*var(--lh-video-ratio)_+_4.75rem))] max-[899px]:min-h-[280px] min-[900px]:min-h-0 min-[900px]:p-4"
              style={{ "--lh-video-ratio": height / width } as CSSProperties}
            >
              {/* The dark stage (dark in both themes): video, captions, controls and timeline in one block. */}
              <div data-testid="stage" className="bg-stage text-stage-foreground shadow-float flex min-h-0 flex-1 flex-col rounded-xl">
                <Video
                  videoRef={videoRef}
                  src={src}
                  poster={media.poster}
                  width={width}
                  height={height}
                  t={t}
                  annotations={annotations}
                  authorOf={authorOf}
                  onToggle={togglePlay}
                  onError={onVideoError}
                  view={videoView}
                  blurred={media.blurred}
                  cursor={actionsOn && hasCursor ? cursor : undefined}
                  intro={<IntroCard state={intro} />}
                  covered={intro.phase === "show" || intro.phase === "hold"}
                  scroll={actionsOn && !intro.phase && scrolls.length > 0 && <ScrollIndicator gestures={scrolls} t={t} />}
                  badge={<SpeedBadge segment={fast} />}
                  captions={
                    // While the intro card shows, it is the caption: no subtitles, no action chips.
                    <CaptionStack
                      actions={actionsOn && !intro.phase && <ActionCaptions caps={storyCaps} navs={typedNavs} t={t} />}
                      subtitles={hasCaptions && captionsOn && !intro.phase && <Captions cues={cues} t={t} />}
                    />
                  }
                />
                {audioSrc && <audio ref={setAudioEl} src={audioSrc} preload="auto" hidden />}
                <Timeline
                  t={t}
                  duration={duration}
                  playing={playing}
                  toggle={togglePlay}
                  seek={seek}
                  rate={playhead.rate}
                  setRate={playhead.setRate}
                  marks={marks}
                  errors={errors}
                  captionsOn={hasCaptions ? captionsOn : undefined}
                  setCaptionsOn={setCaptionsOn}
                  actionsOn={hasActions ? actionsOn : undefined}
                  setActionsOn={setActionsOn}
                  soundsOn={hasSounds ? soundsOn : undefined}
                  setSoundsOn={setSoundsOn}
                  narrationOn={audioSrc ? narrationOn : undefined}
                  setNarrationOn={setNarrationOn}
                  speed={speed}
                  speedOn={speedOn}
                  setSpeedOn={setSpeedOn}
                  className="px-2 pb-1"
                />
              </div>
            </div>
            {!collapsed && <DockHandle dock={dock} controls={dockId} />}
            <section
              id={dockId}
              className={cn("flex shrink-0 flex-col", onRight ? "min-h-0 border-l" : "border-t")}
              style={collapsed ? undefined : onRight ? { width: dock.size } : { height: dock.size }}
              aria-label="Evidence"
              data-slot="panel"
              data-side={onRight ? "right" : "bottom"}
              data-collapsed={collapsed || undefined}
            >
              {panelNode}
            </section>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
