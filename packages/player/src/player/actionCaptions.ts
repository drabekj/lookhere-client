import type { RecordingEvent } from "@lookhere/format/browser";
import { isTypedLoad, safePath } from "./typedNav";

/** Which icon a caption shows. The component maps it to a lucide icon. */
export type ActionIcon = "click" | "type" | "enter" | "key" | "open" | "back" | "forward" | "reload";

/** One short line about what the agent did, shown from `t` until `until` (ms). */
export type ActionCaption = { t: number; until: number; icon: ActionIcon; verb: string; object?: string };

/** A caption shows this long, or until the next one. */
export const CAPTION_MS = 1800;
/** Inputs into the same field this close together are one caption. */
const COLLAPSE_MS = 1500;
/** A spa navigation this soon after an action is the action's result, so no caption. */
const SPA_QUIET_MS = 1000;
const TEXT_MAX = 32;
const URL_MAX = 40;

type Action = Extract<RecordingEvent, { type: "action" }>;
type Nav = Extract<RecordingEvent, { type: "navigation" }>;
type Draft = Omit<ActionCaption, "until"> & { last: number; field?: string; clicked?: string };

/** Cuts `s` to `max` chars with an ellipsis. */
function cut(s: string, max: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** "emailInput" or "email-input" -> "email input". */
function words(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_.]+/g, " ")
    .trim()
    .toLowerCase();
}

const ROLES: Record<string, string> = { a: "link", button: "button", input: "field", textarea: "field", select: "list", summary: "toggle", label: "label", img: "image" };

/** Undoes CSS.escape: hex escapes ("\\31 " -> "1") and escaped chars ("\\." -> "."). */
function unescapeCss(s: string): string {
  return s
    .replace(/\\([0-9a-fA-F]{1,6}) ?/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\(.)/g, "$1");
}

/** A short human name for a recorder selector (see actions-listener.js `selectorOf`). Quoted names come from the page. */
export function selectorName(selector: string): string {
  const attr = /^\[(?:data-testid|aria-label)="((?:[^"\\]|\\.)*)"\]$/.exec(selector);
  if (attr) return `"${cut(unescapeCss(attr[1]!), TEXT_MAX)}"`;
  const id = /^#(.+)$/.exec(selector);
  if (id) return cut(words(unescapeCss(id[1]!)), TEXT_MAX);
  const hasText = /^([a-z0-9]+):has-text\("((?:[^"\\]|\\.)*)"\)$/.exec(selector);
  if (hasText) return `"${cut(hasText[2]!.replace(/\\(.)/g, "$1"), TEXT_MAX)}"`;
  // A path like "div.card > button.primary": the role of the last tag.
  return ROLES[selectorTag(selector)] ?? "element";
}

/** "Control+Shift+k" -> "Ctrl+Shift+K". Only key names reach here (the recorder drops typed characters). */
function keyName(value: string): string {
  return value
    .split("+")
    .map((k) => (k === "Control" ? "Ctrl" : k === "Meta" ? "Cmd" : k.length === 1 ? k.toUpperCase() : k))
    .join("+");
}

/** Host and path, no query (it can hold tokens). A hash route ("#/items") stays unless it has "=" or "&". Same host as `envUrl` -> path only, unless `host`. */
export function shortUrl(url: string, envUrl?: string, host = false): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return cut(url.split(/[?#]/)[0]!, URL_MAX);
  }
  let env: string | undefined;
  try {
    env = envUrl ? new URL(envUrl).host : undefined;
  } catch {
    env = undefined;
  }
  // Token-like segments (reset links, signed ids) become "…", like the address pill.
  const route = u.hash.startsWith("#/") && !/[=&?]/.test(u.hash) ? safePath(u.hash) : "";
  const base = u.pathname.length > 1 ? safePath(u.pathname.replace(/\/$/, "")) : "/";
  const path = base + route;
  const out = host || u.host !== env ? `${u.host}${path === "/" ? "" : path}` : path;
  return cut(out, URL_MAX);
}

/** Tags whose text is their name, even when long ("Download the full report"). */
const CONTROLS = new Set(["a", "button", "summary", "label"]);

/** The tag of a recorder selector, if it shows one ("div:has-text(...)", "div.card > a.x"). */
function selectorTag(selector: string): string {
  const last = selector.split(">").pop()!.trim();
  return /^[a-z0-9]+/.exec(last)?.[0] ?? "";
}

/** Text that is a field value, not a name: mostly digits, spaces and punctuation ("279 231.68"). */
function looksLikeValue(text: string): boolean {
  const chars = text.replace(/\s/g, "");
  const letters = (chars.match(/\p{L}/gu) ?? []).length;
  return letters * 2 < chars.length;
}

/** What a click names: the label, the element text (if it is a name), or the selector. */
function clickObject(a: Action): string {
  if (a.label?.trim()) return cut(a.label, TEXT_MAX);
  const text = a.text?.trim() ?? "";
  if (!text) return selectorName(a.selector);
  const tag = selectorTag(a.selector);
  // Long text is a value only on a known non-control tag. An id selector has no tag: keep its text.
  const valueLike = looksLikeValue(text) || (text.length > TEXT_MAX && tag !== "" && !CONTROLS.has(tag));
  if (!valueLike) return `"${cut(text, TEXT_MAX)}"`;
  // has-text and class path selectors would show the value or only "element".
  if (/:has-text\(/.test(a.selector)) return "a field";
  const name = selectorName(a.selector);
  return name === "element" ? "a field" : name;
}

/**
 * Typed text: never the value (masked or not), the caption names only the field.
 * Choice controls (1.6.0 `control`): "Selected <option> in <label>", "Checked <label>", "Unchecked <label>".
 */
function inputDraft(a: Action): Draft {
  const name = a.label?.trim() ? cut(a.label, TEXT_MAX) : selectorName(a.selector);
  const base = { t: a.t, last: a.t, icon: "click" as const, field: a.selector };
  if (a.control === "select") {
    const option = a.masked ? "" : (a.text?.trim() ?? "");
    return { ...base, verb: "Selected", object: option ? `${cut(option, TEXT_MAX)} in ${name}` : `an option in ${name}` };
  }
  if (a.control === "checkbox") return { ...base, verb: a.value === "false" ? "Unchecked" : "Checked", object: name };
  if (a.control === "radio") return { ...base, verb: "Selected", object: name };
  return { t: a.t, last: a.t, icon: "type", verb: "Typed into", object: name, field: a.selector };
}

function actionDraft(a: Action): Draft | null {
  switch (a.kind) {
    case "click":
      return { t: a.t, last: a.t, icon: "click", verb: "Clicked", object: clickObject(a), clicked: a.selector };
    case "input":
      return inputDraft(a);
    case "keypress": {
      const key = keyName(a.value ?? "");
      if (!key) return null;
      return { t: a.t, last: a.t, icon: key === "Enter" ? "enter" : "key", verb: "Pressed", object: key };
    }
    case "scroll":
    case "move":
      return null;
  }
}

/** Origin + path, so a spa route change to the page that just loaded is not a second caption. */
function pageOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.origin + u.pathname.replace(/\/$/, "");
  } catch {
    return url;
  }
}

function navDraft(n: Nav, first: boolean, envUrl: string | undefined, lastAction: number, lastPage: string | undefined): Draft | null {
  if (n.kind === "spa") {
    if (n.t - lastAction <= SPA_QUIET_MS) return null;
    // The app rewrote the URL of the page that is already on screen: nothing new to tell.
    if (lastPage !== undefined && pageOf(n.url) === lastPage) return null;
    return { t: n.t, last: n.t, icon: "open", verb: "Moved to", object: shortUrl(n.url, envUrl) };
  }
  switch (n.cause) {
    case "back":
      return { t: n.t, last: n.t, icon: "back", verb: "Went back" };
    case "forward":
      return { t: n.t, last: n.t, icon: "forward", verb: "Went forward" };
    case "reload":
      return { t: n.t, last: n.t, icon: "reload", verb: "Reloaded" };
    case "typed":
      return { t: n.t, last: n.t, icon: "open", verb: "Opened", object: shortUrl(n.url, envUrl, true) };
    default:
      // First load (no cause or "other"): the agent opened the page. Later: a page load.
      if (first && (n.cause === undefined || n.cause === "other")) {
        return { t: n.t, last: n.t, icon: "open", verb: "Opened", object: shortUrl(n.url, envUrl, true) };
      }
      return { t: n.t, last: n.t, icon: "open", verb: "Page loaded:", object: shortUrl(n.url, envUrl) };
  }
}

/**
 * Short captions for the agent's actions and page changes, sorted by `t`.
 * Each shows for `CAPTION_MS`, or until the next one starts.
 * `typedPill`: no caption for a typed URL load, the address pill shows it (say it once).
 */
export function actionCaptions(events: RecordingEvent[], envUrl?: string, { typedPill = false } = {}): ActionCaption[] {
  const sorted = events
    .filter((e): e is Action | Nav => e.type === "action" || e.type === "navigation")
    .sort((a, b) => a.t - b.t);
  const drafts: Draft[] = [];
  let firstLoad = true;
  let lastAction = -Infinity;
  let lastPage: string | undefined;
  for (const e of sorted) {
    if (e.type === "action") {
      // Scroll and pointer moves are not things the agent did on purpose: no caption, and they do not hide a spa caption.
      if (e.kind === "scroll" || e.kind === "move") continue;
      lastAction = e.t;
      const prev = drafts[drafts.length - 1];
      if (e.kind === "input" && e.control && prev && (prev.field === e.selector || prev.clicked === e.selector) && e.t - prev.last <= COLLAPSE_MS) {
        // A choice control: one caption with the last choice ("Clicked Size" + "Selected 500 ml in Size" -> the second).
        const d = inputDraft(e);
        Object.assign(prev, { icon: d.icon, verb: d.verb, object: d.object, field: d.field, clicked: undefined, last: e.t });
        continue;
      }
      if (e.kind === "input" && prev?.field === e.selector && e.t - prev.last <= COLLAPSE_MS) {
        prev.last = e.t;
        continue;
      }
      const d = actionDraft(e);
      if (d) drafts.push(d);
    } else {
      const d = typedPill && isTypedLoad(e) ? null : navDraft(e, firstLoad && e.kind === "load", envUrl, lastAction, lastPage);
      if (e.kind === "load") firstLoad = false;
      lastPage = pageOf(e.url);
      if (d) drafts.push(d);
    }
  }
  return drafts.map(({ last, field: _field, clicked: _clicked, ...c }, i) => {
    const next = drafts[i + 1]?.t ?? Infinity;
    return { ...c, until: Math.min(last + CAPTION_MS, next) };
  });
}

/** The caption on screen at `t`, if any. `caps` must be sorted by `t` (as `actionCaptions` returns them). */
export function captionAt(caps: ActionCaption[], t: number): ActionCaption | undefined {
  return caps[captionIndex(caps, t)];
}

/** Index of the caption on screen at `t`, or -1. */
function captionIndex(caps: ActionCaption[], t: number): number {
  let lo = 0;
  let hi = caps.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (caps[mid]!.t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const c = caps[found];
  return c && t < c.until ? found : -1;
}

/** A caption that ended this short a time before the next one started stays under it, dimmed. */
export const TRAIL_GAP_MS = 1200;

/** Icons that mean the page changed. */
export const NAV_ICONS: ReadonlySet<ActionIcon> = new Set<ActionIcon>(["open", "back", "forward", "reload"]);

/**
 * The caption on screen at `t` and, when actions come fast, the one before it (the trail).
 * `previous` only shows with a `current`: when it is still showing, or ended less than `TRAIL_GAP_MS` before `current` started.
 */
export function captionTrail(caps: ActionCaption[], t: number): { current?: ActionCaption; previous?: ActionCaption } {
  const i = captionIndex(caps, t);
  const current = caps[i];
  if (!current) return {};
  const prev = caps[i - 1];
  if (prev && (t < prev.until || current.t - prev.until < TRAIL_GAP_MS)) return { current, previous: prev };
  return { current };
}
