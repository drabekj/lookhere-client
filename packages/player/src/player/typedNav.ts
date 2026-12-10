// A URL typed in the address bar: one timeline for the key sounds (soundPlan) and the address pill (ActionChip).
// Pure, in recording ms (= video time). Same input, same output, so sound and picture stay in step on every play.
import type { RecordingEvent } from "@lookhere/format/browser";

/** The typing of the URL ends this long before the submit. */
export const TYPING_LEAD_MS = 120;
/** Less room than this (from 0 or the previous action to the submit): no keys, only the submit. */
export const MIN_TYPING_ROOM_MS = 300;
/** Typing gaps (reference sample: mostly 25-45 ms, a ~75 ms pause now and then). */
const KEY_GAP_MIN_MS = 24;
const KEY_GAP_SPAN_MS = 20;
const KEY_PAUSE_MS = 45;
/** No key this close after the previous action. */
const KEY_AFTER_ACTION_MS = 20;

/** A number in [-1, 1] from a time and an index. Same input, same output. */
export function seeded(t: number, i: number): number {
  let h = Math.imul(Math.round(t) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(i + 1, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

type NavigationEvent = Extract<RecordingEvent, { type: "navigation" }>;

/** Only a URL typed in the address bar (page.goto too) types and submits. Links, reloads, spa: no. */
export function isTypedLoad(e: NavigationEvent): boolean {
  return e.kind === "load" && e.cause === "typed" && !/^about:/i.test(e.url);
}

/** One key of the typing. `i` = its seed index (soundPlan sets pitch and level from it). */
export type TypedKey = { t: number; i: number };
/** One typed navigation: keys (sorted, can be empty), the submit `S`, the commit `t`, the URL and its pill `text`. */
export type TypedNav = { url: string; text: string; S: number; t: number; keys: TypedKey[] };

/** 6-10 keys that end TYPING_LEAD_MS before S and never start before `floor`. None when the room is too short. */
function keysFor(S: number, room: number, floor: number): TypedKey[] {
  if (room < MIN_TYPING_ROOM_MS) return [];
  const n = 6 + Math.min(4, Math.floor(((seeded(S, 100) + 1) / 2) * 5));
  const pauseAt = 2 + Math.floor(((seeded(S, 101) + 1) / 2) * (n - 3));
  const keys: TypedKey[] = [];
  let t = S - TYPING_LEAD_MS;
  for (let i = n - 1; i >= 0 && t >= floor; i--) {
    keys.push({ t, i });
    t -= Math.round(KEY_GAP_MIN_MS + KEY_GAP_SPAN_MS * ((seeded(S, 20 + i) + 1) / 2) + (i === pauseAt ? KEY_PAUSE_MS : 0));
  }
  return keys.reverse();
}

/**
 * The typed navigations, in event order. S = `startT` (when the navigation started; old files: `t`).
 * The keys never start before 0 or just after the previous action or page load (a move does not count).
 */
export function typedNavTimeline(events: readonly RecordingEvent[]): TypedNav[] {
  const actionTimes = events
    .filter((e) => (e.type === "action" && e.kind !== "move") || (e.type === "navigation" && e.kind === "load"))
    .map((e) => e.t)
    .sort((a, b) => a - b);
  const out: TypedNav[] = [];
  for (const e of events) {
    if (e.type !== "navigation" || !isTypedLoad(e)) continue;
    const S = Math.min(e.startT ?? e.t, e.t);
    const prev = actionTimes.filter((t) => t < S).at(-1);
    const room = prev === undefined ? S : S - prev;
    out.push({ url: e.url, text: addressText(e.url), S, t: e.t, keys: keysFor(S, room, prev === undefined ? 0 : prev + KEY_AFTER_ACTION_MS) });
  }
  return out;
}

/** After the submit the pill holds the full URL this long, then fades. */
export const ADDRESS_HOLD_MS = 600;
export const ADDRESS_FADE_MS = 200;
/** The pill fades in this fast when the typing starts. */
const ADDRESS_IN_MS = 120;
/** Submit press (pill scale dip) and the flash on the Enter key. */
const PRESS_MS = 240;
const PRESS_DEPTH = 0.035;
const FLASH_MS = 400;
/** Max length of the address text. */
const ADDRESS_MAX = 64;

/** A path segment that can be a secret: 20+ chars of token chars (base64, hex, ids with digits or no word breaks), or 16+ chars of letters mixed with digits. */
function tokenLike(seg: string): boolean {
  if (seg.length >= 20 && /^[A-Za-z0-9+/=_~.%-]+$/.test(seg) && (/\d/.test(seg) || !/[-_.]/.test(seg))) return true;
  return seg.length >= 16 && /^[A-Za-z0-9_-]+$/.test(seg) && /[A-Za-z]/.test(seg) && /\d/.test(seg);
}

/** A path with token-like segments replaced by "…" (reset links, signed ids). Words, slugs and numeric ids stay. */
export function safePath(path: string): string {
  return path
    .split("/")
    .map((seg) => (tokenLike(seg) ? "…" : seg))
    .join("/");
}

function cutEnd(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** What the address bar shows: origin + safe path, "?…" for any query (never its values), a hash route. Max ADDRESS_MAX chars. */
export function addressText(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return cutEnd(url, ADDRESS_MAX);
  }
  const path = u.pathname.length > 1 ? safePath(u.pathname.replace(/\/$/, "")) : "";
  const query = u.search ? "?…" : "";
  const route = u.hash.startsWith("#/") && !/[=&?]/.test(u.hash) ? safePath(u.hash) : "";
  const base = path || route ? `${u.origin}${path || (route ? "/" : "")}` : u.origin;
  return cutEnd(`${base}${query}${route}`, ADDRESS_MAX);
}

/**
 * The address pill at `t`. `shown` = chars of `text` on screen. `press` = pill scale (1 = rest), `flash` = Enter key
 * highlight 0-1, `load` = load line fill 0-1, `caret` while typing. `start` = first frame on screen.
 */
export type AddressState = {
  nav: TypedNav;
  start: number;
  text: string;
  shown: number;
  phase: "typing" | "submitted";
  caret: boolean;
  opacity: number;
  press: number;
  flash: number;
  load: number;
};

/**
 * The address pill at video time `t`, or nothing. The latest navigation that is on screen wins.
 * Typing reveals ceil(len * (j + 1) / keys) chars at key j, so the text is full at the last key.
 * `reduced` (prefers-reduced-motion): no typing, the full URL at S, no press or load line, fade only.
 */
export function addressAt(navs: readonly TypedNav[], t: number, reduced: boolean): AddressState | undefined {
  for (let k = navs.length - 1; k >= 0; k--) {
    const nav = navs[k]!;
    const typing = !reduced && nav.keys.length > 0;
    const start = typing ? nav.keys[0]!.t : nav.S;
    const end = nav.S + ADDRESS_HOLD_MS + ADDRESS_FADE_MS;
    if (t < start || t >= end) continue;
    const { text } = nav;
    const submitted = t >= nav.S;
    let shown = text.length;
    if (!submitted && typing) {
      let j = 0;
      while (j + 1 < nav.keys.length && nav.keys[j + 1]!.t <= t) j++;
      shown = Math.ceil((text.length * (j + 1)) / nav.keys.length);
    }
    const since = t - nav.S;
    // No typing: it appears at S in full, so the submit flash shows on its first frame.
    const fadeIn = typing ? Math.min(1, (t - start) / ADDRESS_IN_MS) : 1;
    const fadeOut = Math.min(1, (end - t) / ADDRESS_FADE_MS);
    return {
      nav,
      start,
      text,
      shown,
      phase: submitted ? "submitted" : "typing",
      caret: typing && !submitted,
      opacity: Math.min(fadeIn, fadeOut),
      press: !reduced && submitted && since < PRESS_MS ? 1 - PRESS_DEPTH * Math.sin((Math.PI * since) / PRESS_MS) : 1,
      flash: submitted ? Math.max(0, 1 - since / FLASH_MS) : 0,
      load: !reduced && submitted ? Math.min(1, since / ADDRESS_HOLD_MS) : 0,
    };
  }
  return undefined;
}
