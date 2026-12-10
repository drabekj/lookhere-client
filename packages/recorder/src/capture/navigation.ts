import type { RecordingEvent } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import type { Sanitizer } from "../sanitize.js";
import type { Clock } from "./clock.js";
import { withTimeout } from "./timeout.js";

type NavigationEvent = Extract<RecordingEvent, { type: "navigation" }>;
type Cause = NonNullable<NavigationEvent["cause"]>;
type History = { currentIndex: number; entries: { id: number; transitionType: string }[] };

export interface NavigationCapture {
  /** Resolves when all pending events have sunk, also those that come while it waits. */
  flush(): Promise<void>;
}

/** A history read that takes longer than this gives a load event without a cause. */
const HISTORY_TIMEOUT_MS = 1000;
/** Start times kept for navigations that did not commit yet (cancelled ones never do). */
const MAX_STARTS = 20;
/** `frameStartedNavigating` types that stay in the same document (no load follows). */
const SAME_DOCUMENT = new Set(["sameDocument", "historySameDocument"]);

const TRANSITIONS: Record<string, Cause> = { reload: "reload", typed: "typed", address_bar: "typed", link: "link", form_submit: "form" };

/** Why the page changed, from the history before and after a main-frame load. */
export function navigationCause(before: History | undefined, after: History): Cause {
  const ids = (h: History) => h.entries.map((x) => x.id).join(",");
  if (before && ids(before) === ids(after)) {
    if (after.currentIndex < before.currentIndex) return "back";
    if (after.currentIndex > before.currentIndex) return "forward";
  }
  const type = after.entries[after.currentIndex]?.transitionType ?? "";
  return TRANSITIONS[type] ?? "other";
}

/**
 * Emits `navigation` events for the main frame: full loads (`load`) and same-document changes (`spa`).
 * A load gets its `cause` from `Page.getNavigationHistory`. That read does not block capture:
 * the event keeps the `t` of `frameNavigated` and sinks when the answer comes (or without a cause).
 * `t` is the commit (first response bytes). `startT` is when the navigation started
 * (`Page.frameStartedNavigating`, browser- and renderer-initiated): the moment the URL was submitted.
 */
export async function attachNavigation(
  cdp: CDPSession,
  clock: Clock,
  sink: (e: RecordingEvent) => void,
  s: Sanitizer,
  o: { historyTimeoutMs?: number } = {},
): Promise<NavigationCapture> {
  const timeoutMs = o.historyTimeoutMs ?? HISTORY_TIMEOUT_MS;
  let mainFrameId: string | undefined;
  let history: History | undefined;
  /** loaderId -> recording ms of the first `frameStartedNavigating` for it. */
  const starts = new Map<string, number>();
  /**
   * All events go through this chain, in arrival order: each read compares with the history of
   * the load before it, and an spa event never sinks before the load it follows.
   */
  let chain: Promise<void> = Promise.resolve();
  const readHistory = () => withTimeout(cdp.send("Page.getNavigationHistory") as Promise<History>, timeoutMs);

  cdp.on("Page.frameStartedNavigating", (p) => {
    if (mainFrameId !== undefined && p.frameId !== mainFrameId) return;
    if (SAME_DOCUMENT.has(p.navigationType) || starts.has(p.loaderId)) return;
    starts.set(p.loaderId, clock.now());
    if (starts.size > MAX_STARTS) starts.delete(starts.keys().next().value!);
  });

  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (frame.parentId) return;
    mainFrameId = frame.id;
    const url = frame.url + (frame.urlFragment ?? "");
    const e: NavigationEvent = { t: clock.now(), type: "navigation", kind: "load", url: s.url(url) };
    const startT = frame.loaderId === undefined ? undefined : starts.get(frame.loaderId);
    if (startT !== undefined) {
      e.startT = Math.min(startT, e.t);
      starts.delete(frame.loaderId);
    }
    // Sent now (not in the chain), so the answer is the history right after this load.
    const read = readHistory();
    read.catch(() => undefined);
    chain = chain.then(async () => {
      try {
        const after = await read;
        e.cause = navigationCause(history, after);
        history = after;
      } catch {
        // No answer (Chrome busy or gone): the load still counts, without a cause.
      }
      sink(e);
    });
  });

  cdp.on("Page.navigatedWithinDocument", (p) => {
    if (mainFrameId !== undefined && p.frameId !== mainFrameId) return;
    const e: NavigationEvent = { t: clock.now(), type: "navigation", kind: "spa", url: s.url(p.url) };
    chain = chain.then(() => sink(e));
  });

  await cdp.send("Page.enable");
  const { frameTree } = await cdp.send("Page.getFrameTree");
  mainFrameId ??= frameTree.frame.id;
  // The start state, so the first load can be told apart from back/forward.
  history ??= await readHistory().catch(() => undefined);
  const flush = async () => {
    let seen: Promise<void>;
    do {
      seen = chain;
      await seen;
    } while (seen !== chain);
  };
  return { flush };
}
