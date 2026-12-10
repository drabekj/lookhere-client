import { useEffect, useMemo, useRef } from "react";

/** After the user scrolls a list, it does not follow the play head for this long. */
export const USER_SCROLL_HOLD_MS = 3000;

/** Index of the last item with `t <= playhead` (items sorted by `t`), or -1. Binary search. */
export function followIndex(items: readonly { t: number }[], t: number): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid]!.t <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export type FollowScroll = {
  /** The list's scroll element. User scrolls on it pause the follow. */
  scrollEl: HTMLElement | null;
  /** Brings an index into view (the virtualizer's scrollToIndex). */
  scrollToIndex(index: number): void;
};

/**
 * The index of the last row at or before the play head. With `scroll`, the list also scrolls
 * to keep that row in view, unless the user scrolled the list in the last 3 s.
 */
export function useFollow(items: readonly { t: number }[], t: number, scroll?: FollowScroll): number {
  const index = useMemo(() => followIndex(items, t), [items, t]);
  const lastUserScroll = useRef(-Infinity);
  const el = scroll?.scrollEl ?? null;

  useEffect(() => {
    if (!el) return;
    const mark = () => {
      lastUserScroll.current = performance.now();
    };
    // Wheel, touch, scrollbar drag and keys are the user. A plain "scroll" event is also us.
    const names = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const n of names) el.addEventListener(n, mark, { passive: true });
    return () => {
      for (const n of names) el.removeEventListener(n, mark);
    };
  }, [el]);

  const scrollToIndex = scroll?.scrollToIndex;
  useEffect(() => {
    if (!scrollToIndex || index < 0) return;
    if (performance.now() - lastUserScroll.current < USER_SCROLL_HOLD_MS) return;
    scrollToIndex(index);
  }, [index, scrollToIndex]);

  return index;
}
