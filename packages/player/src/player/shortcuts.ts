import { useEffect, useRef } from "react";

/** One video frame for `,` and `.` (25 fps). */
export const FRAME_MS = 40;
/** `j` and `l` jump this far. */
export const JUMP_MS = 5000;
/** A mark this close to the play head counts as "here", so `m` moves on to the next one. */
const MARK_EPSILON_MS = 20;

export type ShortcutContext = {
  t: number;
  duration: number;
  /** Mark times in ms, in any order. */
  marks: number[];
  seek(ms: number): void;
  toggle(): void;
  pause(): void;
  /** `1`-`5`: select a panel tab (1-based). */
  setTab(n: number): void;
  /** `f`: toggle fullscreen for the video. */
  fullscreen?(): void;
  /** `z`: next zoom step for the video. */
  zoom?(): void;
  /** `c`: show or hide captions. Unset when there are no captions. */
  captions?(): void;
  /** `a`: show or hide action captions and the agent cursor. Unset when there are none. */
  actions?(): void;
  /** `d`: collapse or open the evidence dock. */
  dock?(): void;
  /** `s`: switch the dock scope between "This step" and "All". Unset when there are no steps. */
  scope?(): void;
  /** `b`: "Speed up quiet parts" on or off. Unset when nothing plays fast. */
  speed?(): void;
};

/** True when keys typed into `target` belong to a text field, not to the player. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !== null;
}

/** Widgets that own every key (menus and lists use letters for type-ahead). */
const ALL_KEYS = "[role=menu], [role=menubar], [role=listbox]";
/** Widgets that own Space and Enter. Their other keys (arrows, Home, End) are not player shortcuts. */
const ACTIVATE_KEYS = "button, [role=button], a[href], summary, [role=slider], [role=tablist], [role=tab]";
/** The player's own scrubber (on the Slider root): shortcuts keep working after a drag leaves focus on its thumb. */
const OWN_SCRUBBER = "[data-lookhere-scrubber]";

/** True when the focused element already owns the key, so the player must not act on it. */
export function isOwnedByFocus(e: KeyboardEvent): boolean {
  const target = e.target;
  if (!(target instanceof Element)) return false;
  if (target.closest(ALL_KEYS)) return true;
  // Only the scrubber thumb itself is exempt; tick buttons next to it still own Space/Enter.
  if (target.closest("[role=slider]")?.closest(OWN_SCRUBBER)) return false;
  // The intro card owns Enter (hide) only; Space still plays.
  if (e.key === " " && target.closest("[data-lookhere-intro]")) return false;
  return (e.key === " " || e.key === "Enter") && target.closest(ACTIVATE_KEYS) !== null;
}

/** Runs the player shortcut for `e`. Returns true (and prevents the default) when the key was used. */
export function handleShortcut(e: KeyboardEvent, c: ShortcutContext): boolean {
  if (e.defaultPrevented) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (isTypingTarget(e.target) || isOwnedByFocus(e)) return false;
  const clamp = (ms: number) => Math.max(0, Math.min(ms, c.duration));
  const sorted = [...c.marks].sort((a, b) => a - b);
  let run: (() => void) | null = null;

  switch (e.key) {
    case " ":
      run = c.toggle;
      break;
    case "k":
    case "K":
      run = c.pause;
      break;
    case "j":
    case "J":
      run = () => c.seek(clamp(c.t - JUMP_MS));
      break;
    case "l":
    case "L":
      run = () => c.seek(clamp(c.t + JUMP_MS));
      break;
    case ",":
      run = () => c.seek(clamp(c.t - FRAME_MS));
      break;
    case ".":
      run = () => c.seek(clamp(c.t + FRAME_MS));
      break;
    case "m":
    case "M":
      if (e.shiftKey) {
        const prev = sorted.filter((m) => m < c.t - MARK_EPSILON_MS).pop();
        if (prev !== undefined) run = () => c.seek(prev);
      } else {
        const next = sorted.find((m) => m > c.t + MARK_EPSILON_MS);
        if (next !== undefined) run = () => c.seek(next);
      }
      break;
    case "f":
    case "F":
      if (c.fullscreen) run = c.fullscreen;
      break;
    case "z":
    case "Z":
      if (c.zoom) run = c.zoom;
      break;
    case "c":
    case "C":
      if (c.captions) run = c.captions;
      break;
    case "a":
    case "A":
      if (c.actions) run = c.actions;
      break;
    case "d":
    case "D":
      if (c.dock) run = c.dock;
      break;
    case "s":
    case "S":
      if (c.scope) run = c.scope;
      break;
    case "b":
    case "B":
      if (c.speed) run = c.speed;
      break;
    default:
      if (/^[1-5]$/.test(e.key)) {
        const n = Number(e.key);
        run = () => c.setTab(n);
      }
  }

  if (!run) return false;
  e.preventDefault();
  run();
  return true;
}

/** Listens for the player shortcuts on `window`. The latest context is used on each key. */
export function useShortcuts(c: ShortcutContext): void {
  const ref = useRef(c);
  ref.current = c;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      handleShortcut(e, ref.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
