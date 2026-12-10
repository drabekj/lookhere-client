// Evidence dock size, side and open state: a viewer setting in localStorage, never page data.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type DockSide = "bottom" | "right";
/** Size in px per side (null = the default size). `open` false = only the tab bar shows (the default). */
export type DockPrefs = { side: DockSide; bottom: number | null; right: number | null; open: boolean };

export const DOCK_KEY = "lookhere.dock";
/** Keyboard step of the resize handle. */
export const DOCK_STEP_PX = 24;
/** Smallest dock: height at the bottom, width on the right (the tab bar needs about 280 px). */
export const DOCK_MIN: Record<DockSide, number> = { bottom: 120, right: 280 };
/** Largest dock, as a share of the stage (the column with the video and the dock). */
export const DOCK_MAX_SHARE = 0.75;
/** On the right, the video column keeps at least this width (enough for the timeline row). */
export const VIDEO_MIN_W = 400;
/** Under this width the player stacks its columns, and the dock is always at the bottom. */
export const NARROW_QUERY = "(max-width: 899px)";

const DEFAULT_PREFS: DockPrefs = { side: "bottom", bottom: null, right: null, open: false };

const isSize = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Reads the saved setting. Bad data or blocked storage (file:// pages, privacy modes) gives the defaults.
 * Old saved prefs have no `open`: the dock starts collapsed. */
export function readDockPrefs(): DockPrefs {
  try {
    const raw = window.localStorage.getItem(DOCK_KEY);
    if (!raw) return DEFAULT_PREFS;
    const v = JSON.parse(raw) as Partial<Record<keyof DockPrefs, unknown>> | null;
    if (!v || typeof v !== "object") return DEFAULT_PREFS;
    return {
      side: v.side === "right" ? "right" : "bottom",
      bottom: isSize(v.bottom) ? v.bottom : null,
      right: isSize(v.right) ? v.right : null,
      open: v.open === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writeDockPrefs(p: DockPrefs) {
  try {
    window.localStorage.setItem(DOCK_KEY, JSON.stringify(p));
  } catch {
    // Storage is blocked or full: the setting lives for this page only.
  }
}

export function dockMax(side: DockSide, stage: number): number {
  let max = Math.floor(stage * DOCK_MAX_SHARE);
  if (side === "right") max = Math.min(max, stage - VIDEO_MIN_W);
  return Math.max(DOCK_MIN[side], max);
}

/** Keeps a size between the min and the max (75% of the stage; on the right also VIDEO_MIN_W for the video). The min wins on a tiny stage. */
export function clampDock(size: number, side: DockSide, stage: number): number {
  return Math.round(Math.min(Math.max(size, DOCK_MIN[side]), dockMax(side, stage)));
}

/** Default size: at the bottom about a quarter of the window height (like before), on the right 420 px. */
function dockDefault(side: DockSide, narrow: boolean): number {
  if (side === "right") return 420;
  if (narrow) return 360;
  return Math.min(Math.max(window.innerHeight * 0.26, 170), 280);
}

function useNarrow(): boolean {
  const get = () => typeof window.matchMedia === "function" && window.matchMedia(NARROW_QUERY).matches;
  const [narrow, setNarrow] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(NARROW_QUERY);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return narrow;
}

export type Dock = {
  /** The side in use: the saved side, or the bottom on narrow screens and for a custom panel. */
  side: DockSide;
  /** False on narrow screens and for a custom panel: the side toggle is hidden. */
  canSide: boolean;
  size: number;
  min: number;
  max: number;
  /** `save` false = only show it (a drag in progress); call commit() at the end. */
  setSize(px: number, save?: boolean): void;
  /** Saves the current setting (drag end). */
  commit(): void;
  setSide(side: DockSide): void;
  /** Back to the default size of the current side. */
  reset(): void;
  /** False = only the tab bar shows. Always true for a custom panel (it never collapses). */
  open: boolean;
  /** Opens or collapses the dock and saves the choice. No-op for a custom panel. */
  setOpen(open: boolean): void;
  /** Opens a collapsed dock, collapses an open one. */
  toggleOpen(): void;
  /** Put on the stage element: its size sets the max. */
  stageRef(el: HTMLElement | null): void;
};

/** Dock size, side and open state, saved per viewer. `bottomOnly` = always at the bottom (custom panel slot). */
export function useDock(bottomOnly = false): Dock {
  const [prefs, setPrefsState] = useState(readDockPrefs);
  // The latest setting, so a save right after a change writes the new value.
  const prefsRef = useRef(prefs);
  const update = useCallback((fn: (p: DockPrefs) => DockPrefs, save: boolean) => {
    const next = fn(prefsRef.current);
    if (next !== prefsRef.current) {
      prefsRef.current = next;
      setPrefsState(next);
    }
    if (save) writeDockPrefs(next);
  }, []);
  const narrow = useNarrow();
  const side: DockSide = narrow || bottomOnly ? "bottom" : prefs.side;
  const [stageEl, setStageEl] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    if (!stageEl) return;
    const measure = () => {
      const r = stageEl.getBoundingClientRect();
      setRect((old) => (old.w === r.width && old.h === r.height ? old : { w: r.width, h: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stageEl);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [stageEl]);

  // No layout yet (or jsdom): use the window size. Narrow screens scroll, and the stage holds the dock,
  // so its height grows with each drag: use the window height there.
  const stage =
    side === "bottom" ? (narrow ? window.innerHeight : rect.h || window.innerHeight) : rect.w || window.innerWidth;
  const stageNow = useRef(stage);
  stageNow.current = stage;
  const size = clampDock(prefs[side] ?? dockDefault(side, narrow), side, stage);

  // Writes happen only on a real change by the viewer (key, drag end, side, reset), never on mount.
  const setSize = useCallback(
    (px: number, save = true) => {
      const next = clampDock(px, side, stageNow.current);
      update((p) => (p[side] === next ? p : { ...p, [side]: next }), save);
    },
    [side, update],
  );
  const commit = useCallback(() => update((p) => p, true), [update]);
  const setSide = useCallback((s: DockSide) => update((p) => (p.side === s ? p : { ...p, side: s }), true), [update]);
  const reset = useCallback(() => update((p) => (p[side] === null ? p : { ...p, [side]: null }), true), [side, update]);
  // Saved only on a change, so repeat opens (keys 1-5, rail links) write nothing.
  const setOpen = useCallback(
    (open: boolean) => {
      if (bottomOnly || prefsRef.current.open === open) return;
      update((p) => ({ ...p, open }), true);
    },
    [bottomOnly, update],
  );
  const toggleOpen = useCallback(() => setOpen(!prefsRef.current.open), [setOpen]);

  return {
    side,
    canSide: !narrow && !bottomOnly,
    size,
    min: DOCK_MIN[side],
    max: dockMax(side, stage),
    setSize,
    commit,
    setSide,
    reset,
    open: bottomOnly || prefs.open,
    setOpen,
    toggleOpen,
    stageRef: setStageEl,
  };
}
