import { errorEvents, type Comment, type RecordingEvent, type Mark } from "@lookhere/format/browser";
import { isBad, isFirstParty } from "@/panels/network";

/**
 * One step and the data time it covers. `fromMs` starts a little before the mark (see STEP_LEAD_MS),
 * so the click that the agent marked right after it belongs to the step. Seek, the active step and the
 * timeline segments use `mark.atMs`.
 */
export type StepWindow = { mark: Mark; index: number; fromMs: number; toMs: number };

/** Counts of events in a step window. */
export type StepEvidence = { errors: number; failedRequests: number; actions: number; requests: number };

/**
 * The data window of a step starts this long before its mark: agents mark a step just after the action
 * (the Crash click comes some ms before "3. Crash"). Capped at half the gap to the previous mark.
 */
export const STEP_LEAD_MS = 300;

/**
 * The steps in time order. `fromMs` = `atMs` minus the lead; `toMs` = the next step's `fromMs`. The last
 * step is open-ended (`Infinity`), so events and comments at or after the end still belong to it.
 */
export function stepWindows(marks: Mark[]): StepWindow[] {
  const sorted = [...marks].sort((a, b) => a.atMs - b.atMs);
  const from = sorted.map((m, i) => {
    const gap = i === 0 ? Infinity : m.atMs - sorted[i - 1]!.atMs;
    return Math.max(0, m.atMs - Math.min(STEP_LEAD_MS, gap / 2));
  });
  return sorted.map((mark, index) => ({
    mark,
    index,
    fromMs: from[index]!,
    toMs: index + 1 < sorted.length ? from[index + 1]! : Infinity,
  }));
}

const inWindow = (t: number, w: Pick<StepWindow, "fromMs" | "toMs">) => t >= w.fromMs && t < w.toMs;

/**
 * Evidence counts for events with `fromMs <= t < toMs`. Same rules as the panel badges:
 * errors = exceptions and console errors (see `errorEvents`); requests and failed requests = first-party only.
 */
export function stepEvidence(
  window: Pick<StepWindow, "fromMs" | "toMs">,
  events: RecordingEvent[],
  envUrl: string,
): StepEvidence {
  // errorEvents drops Chrome's "Failed to load resource" lines for failed requests; it needs all events for that.
  const errors = errorEvents(events).filter((e) => (e.type === "console" || e.type === "error") && inWindow(e.t, window)).length;
  let failedRequests = 0;
  let actions = 0;
  let requests = 0;
  for (const e of events) {
    if (!inWindow(e.t, window)) continue;
    if (e.type === "navigation" || (e.type === "action" && e.kind !== "move")) actions++;
    else if (e.type === "network" && isFirstParty(e.url, envUrl)) {
      // First-party only, like the Network tab default ("Hide third-party").
      requests++;
      if (isBad(e)) failedRequests++;
    }
  }
  return { errors, failedRequests, actions, requests };
}

/**
 * Index of the window that holds `t` (the last window with `fromMs <= t`), or -1 when `t` is before the first step.
 * Binary search; `windows` must be in time order (as from `stepWindows`).
 */
export function windowOf(windows: Pick<StepWindow, "fromMs">[], t: number): number {
  let lo = 0;
  let hi = windows.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (windows[mid]!.fromMs <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

const zero = (): StepEvidence => ({ errors: 0, failedRequests: 0, actions: 0, requests: 0 });

/** Evidence for every window in one pass (same rules as `stepEvidence`). One entry per window, same order. */
export function stepEvidenceAll(windows: StepWindow[], events: RecordingEvent[], envUrl: string): StepEvidence[] {
  const out = windows.map(zero);
  if (windows.length === 0) return out;
  const bucket = (t: number) => {
    const i = windowOf(windows, t);
    return i >= 0 && t < windows[i]!.toMs ? out[i] : undefined;
  };
  for (const e of errorEvents(events)) {
    if (e.type === "console" || e.type === "error") {
      const b = bucket(e.t);
      if (b) b.errors++;
    }
  }
  for (const e of events) {
    if (e.type !== "action" && e.type !== "navigation" && e.type !== "network") continue;
    // Pointer moves are not evidence.
    if (e.type === "action" && e.kind === "move") continue;
    const b = bucket(e.t);
    if (!b) continue;
    if (e.type === "network") {
      if (!isFirstParty(e.url, envUrl)) continue;
      b.requests++;
      if (isBad(e)) b.failedRequests++;
    } else b.actions++;
  }
  return out;
}

/** Comments with an `atMs` in the window, in time order. */
export function commentsInWindow(comments: Comment[], window: Pick<StepWindow, "fromMs" | "toMs">): Comment[] {
  return comments
    .filter((c) => c.atMs !== undefined && inWindow(c.atMs, window))
    .sort((a, b) => a.atMs! - b.atMs!);
}

/** The id of the step the play head is in: the last mark at or before `t` (video time can read a hair early). */
export function activeMarkId(marks: Mark[], t: number): string | undefined {
  let active: Mark | undefined;
  for (const m of marks) if (m.atMs <= t + 20 && (!active || m.atMs >= active.atMs)) active = m;
  return active?.id;
}

/**
 * The step label without a number prefix: agents often write "1. Load data", "1) Load data" or
 * "Step 1: Load data". The rail shows its own number, so such a prefix goes (an agent number can be
 * wrong after a re-order). A label that would be empty is kept as written. `_n` (the step number) is
 * not needed any more; it stays so older callers still compile.
 */
export function stepLabel(label: string, _n?: number): string {
  // "Step 3:" any separator; a bare number only with 1-2 digits and ".", ")" or "-" ("404: Not found" stays).
  const m = /^\s*(?:step\s*\d{1,3}\s*(?:[.):]|-)|\d{1,2}\s*(?:[.)]|-))\s+/i.exec(label);
  if (!m) return label;
  const rest = label.slice(m[0].length);
  return rest.trim() ? rest : label;
}

/** A sped-up part of the video (same shape as `speedSegments` in speed.ts). */
export type SpeedSpan = { fromMs: number; toMs: number; rate: number };

/**
 * The play rate hint for each step: the highest rate (> 1) of a sped-up span that overlaps the step,
 * from its mark to the next mark. `undefined` = the step plays at normal speed.
 */
export function stepRates(windows: StepWindow[], spans: SpeedSpan[]): (number | undefined)[] {
  return windows.map((w, i) => {
    const from = w.mark.atMs;
    const to = windows[i + 1]?.mark.atMs ?? Infinity;
    let best: number | undefined;
    for (const s of spans) {
      if (s.rate > 1 && s.fromMs < to && s.toMs > from && (best === undefined || s.rate > best)) best = s.rate;
    }
    return best;
  });
}

/** "4x", "1.5x". */
export const rateLabel = (rate: number) => `${Number(rate.toFixed(1))}x`;

/** The last mark (in time order) that has an expected or actual text: the bug in one pair. */
export function lastExpectation(marks: Mark[]): Pick<Mark, "expected" | "actual"> | undefined {
  let best: Mark | undefined;
  for (const m of marks) if ((m.expected || m.actual) && (!best || m.atMs >= best.atMs)) best = m;
  return best && { expected: best.expected, actual: best.actual };
}
