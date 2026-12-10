// jsdom has no layout. Give the virtual lists a sized scroll element (600 px) and sized rows
// (32 px), so tests measure real windowing.
import { afterEach, beforeEach } from "vitest";

export const VIEWPORT_PX = 600;
export const ROW_PX = 32;

export function useLayoutMocks() {
  const restore: (() => void)[] = [];
  beforeEach(() => {
    const proto = HTMLElement.prototype;
    for (const [prop, get] of [
      ["clientHeight", (el: HTMLElement) => (el.hasAttribute("data-virtual-scroll") ? VIEWPORT_PX : 0)],
      ["clientWidth", (el: HTMLElement) => (el.hasAttribute("data-virtual-scroll") ? 480 : 0)],
      ["offsetHeight", (el: HTMLElement) => (el.hasAttribute("data-index") ? ROW_PX : 0)],
    ] as const) {
      const old = Object.getOwnPropertyDescriptor(proto, prop);
      Object.defineProperty(proto, prop, {
        configurable: true,
        get(this: HTMLElement) {
          return get(this);
        },
      });
      restore.push(() => old && Object.defineProperty(proto, prop, old));
    }
  });
  afterEach(() => {
    for (const r of restore.splice(0)) r();
  });
}
