import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Recording, RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { DOCK_KEY, clampDock, readDockPrefs } from "../src/player/dock";
import { makeRecording } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

const events: RecordingEvent[] = [{ t: 200, type: "action", kind: "click", selector: "#open" }];
function recording(): Recording {
  const ex = makeRecording(events);
  ex.marks = [{ id: "m1", atMs: 0, label: "Open the queue", author: "Claude" }];
  return ex;
}

// jsdom has no layout: the stage falls back to the window size (1024 x 768).
const MAX_BOTTOM = Math.floor(768 * 0.75);
// On the right, the video keeps at least 400 px.
const MAX_RIGHT = Math.min(Math.floor(1024 * 0.75), 1024 - 400);
const handle = () => screen.getByRole("separator", { name: "Resize evidence dock" });
const dock = () => screen.getByRole("region", { name: "Evidence" });
const now = () => Number(handle().getAttribute("aria-valuenow"));
const key = (k: string) => act(() => void fireEvent.keyDown(handle(), { key: k }));
const press = (k: string) => act(() => void fireEvent.keyDown(window, { key: k }));
const stored = () => JSON.parse(localStorage.getItem(DOCK_KEY) ?? "null");

function mockNarrow(narrow: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: narrow && query.includes("max-width"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })),
  );
}

// The dock starts collapsed; these tests start with it open (a saved pref).
const OPEN = JSON.stringify({ open: true });
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(DOCK_KEY, OPEN);
});
afterEach(() => vi.unstubAllGlobals());

describe("dock resize handle", () => {
  it("is a horizontal separator at the bottom, with value, min and max", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(handle().getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle().getAttribute("aria-valuemin")).toBe("120");
    expect(handle().getAttribute("aria-valuemax")).toBe(String(MAX_BOTTOM));
    expect(handle().tabIndex).toBe(0);
    expect(dock().style.height).toBe(`${now()}px`);
  });

  it("drag up makes the dock taller, drag down smaller, inside min and max", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    const start = now();
    fireEvent.pointerDown(handle(), { clientY: 500, pointerId: 1, button: 0 });
    fireEvent.pointerMove(handle(), { clientY: 400, pointerId: 1 });
    expect(now()).toBe(start + 100);
    expect(dock().style.height).toBe(`${start + 100}px`);
    fireEvent.pointerMove(handle(), { clientY: 2000, pointerId: 1 });
    expect(now()).toBe(120);
    fireEvent.pointerUp(handle(), { clientY: 2000, pointerId: 1 });
    // After pointer up, moves do nothing.
    fireEvent.pointerMove(handle(), { clientY: 0, pointerId: 1 });
    expect(now()).toBe(120);
  });

  it("arrows move by 24 px, Home and End go to min and max, double-click resets", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    const start = now();
    key("ArrowUp");
    expect(now()).toBe(start + 24);
    key("ArrowDown");
    key("ArrowDown");
    expect(now()).toBe(start - 24);
    key("Home");
    expect(now()).toBe(120);
    key("End");
    expect(now()).toBe(MAX_BOTTOM);
    fireEvent.doubleClick(handle());
    expect(now()).toBe(start);
  });

  it("handle keys do not run player shortcuts; `d` still hides the dock and the handle", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    key("Home");
    expect(dock().hasAttribute("data-collapsed")).toBe(false);
    press("d");
    expect(dock().hasAttribute("data-collapsed")).toBe(true);
    expect(screen.queryByRole("separator", { name: "Resize evidence dock" })).toBeNull();
    press("d");
    expect(now()).toBe(120);
  });
});

describe("dock side", () => {
  it("the header toggle moves the dock to the right and back; the handle resizes the width", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    fireEvent.click(screen.getByRole("button", { name: "Dock on the right" }));
    expect(handle().getAttribute("aria-orientation")).toBe("vertical");
    expect(handle().getAttribute("aria-valuemin")).toBe("280");
    expect(handle().getAttribute("aria-valuemax")).toBe(String(MAX_RIGHT));
    expect(dock().getAttribute("data-side")).toBe("right");
    expect(dock().style.width).toBe(`${now()}px`);
    const start = now();
    key("ArrowLeft");
    expect(now()).toBe(start + 24);
    key("ArrowRight");
    expect(now()).toBe(start);
    fireEvent.pointerDown(handle(), { clientX: 600, pointerId: 1, button: 0 });
    fireEvent.pointerMove(handle(), { clientX: 550, pointerId: 1 });
    fireEvent.pointerUp(handle(), { clientX: 550, pointerId: 1 });
    expect(now()).toBe(start + 50);
    fireEvent.click(screen.getByRole("button", { name: "Dock at the bottom" }));
    expect(handle().getAttribute("aria-orientation")).toBe("horizontal");
    expect(dock().getAttribute("data-side")).toBe("bottom");
  });

  it("the custom panel slot stays at the bottom and has no side toggle (and never collapses)", () => {
    // An old pref with no `open`: a custom panel still shows open.
    localStorage.setItem(DOCK_KEY, JSON.stringify({ side: "right", bottom: 200, right: 400 }));
    render(<LookHerePlayer recording={recording()} media={{}} panel={() => <div>custom</div>} />);
    expect(handle().getAttribute("aria-orientation")).toBe("horizontal");
    expect(now()).toBe(200);
    expect(screen.queryByRole("button", { name: /Dock on the right|Dock at the bottom/ })).toBeNull();
  });
});

describe("dock settings in localStorage", () => {
  it("saves side and size, and the next player reads them", () => {
    const { unmount } = render(<LookHerePlayer recording={recording()} media={{}} />);
    key("Home");
    fireEvent.click(screen.getByRole("button", { name: "Dock on the right" }));
    key("End");
    expect(stored()).toEqual({ side: "right", bottom: 120, right: MAX_RIGHT, open: true });
    unmount();
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(handle().getAttribute("aria-orientation")).toBe("vertical");
    expect(now()).toBe(MAX_RIGHT);
  });

  it("double-click forgets the size (back to the default)", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    key("Home");
    fireEvent.doubleClick(handle());
    expect(stored().bottom).toBeNull();
  });

  it("bad or blocked storage gives the defaults and no crash", () => {
    localStorage.setItem(DOCK_KEY, "{not json");
    expect(readDockPrefs()).toEqual({ side: "bottom", bottom: null, right: null, open: false });
    localStorage.setItem(DOCK_KEY, JSON.stringify({ side: "left", bottom: "big", right: -5 }));
    expect(readDockPrefs()).toEqual({ side: "bottom", bottom: null, right: null, open: false });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    try {
      render(<LookHerePlayer recording={recording()} media={{}} />);
      // Blocked storage: collapsed by default; opening still works for this page.
      expect(dock().hasAttribute("data-collapsed")).toBe(true);
      press("d");
      key("ArrowUp");
      expect(handle()).toBeTruthy();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("clampDock keeps sizes inside min and 75% of the stage", () => {
    expect(clampDock(50, "bottom", 800)).toBe(120);
    expect(clampDock(900, "bottom", 800)).toBe(600);
    expect(clampDock(100, "right", 1000)).toBe(280);
    // A tiny stage: the min wins over the max.
    expect(clampDock(500, "bottom", 100)).toBe(120);
  });
});

describe("review fixes", () => {
  it("the right dock leaves the video at least 400 px (min still wins)", () => {
    vi.stubGlobal("innerWidth", 900);
    localStorage.setItem(DOCK_KEY, JSON.stringify({ side: "right", bottom: null, right: 9999, open: true }));
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(now()).toBe(900 - 400);
    expect(handle().getAttribute("aria-valuemax")).toBe("500");
    expect(clampDock(9999, "right", 500)).toBe(280);
  });

  it("narrow screens: the max uses the window height, not the stage (which holds the dock)", () => {
    mockNarrow(true);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 2000 } as DOMRect);
    try {
      render(<LookHerePlayer recording={recording()} media={{}} />);
      expect(handle().getAttribute("aria-valuemax")).toBe(String(MAX_BOTTOM));
      key("End");
      expect(now()).toBe(MAX_BOTTOM);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("a drag saves once, on pointer up; keys save at once", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    const set = vi.spyOn(Storage.prototype, "setItem");
    try {
      const start = now();
      fireEvent.pointerDown(handle(), { clientY: 500, pointerId: 1, button: 0 });
      for (const y of [490, 480, 470, 460]) fireEvent.pointerMove(handle(), { clientY: y, pointerId: 1 });
      expect(set).not.toHaveBeenCalled();
      fireEvent.pointerUp(handle(), { clientY: 460, pointerId: 1 });
      expect(set).toHaveBeenCalledTimes(1);
      expect(stored().bottom).toBe(start + 40);
      key("ArrowUp");
      expect(set).toHaveBeenCalledTimes(2);
      expect(stored().bottom).toBe(start + 64);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("narrow screens", () => {
  it("a stored right side falls back to the bottom, with no side toggle", () => {
    mockNarrow(true);
    localStorage.setItem(DOCK_KEY, JSON.stringify({ side: "right", bottom: null, right: 400, open: true }));
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(handle().getAttribute("aria-orientation")).toBe("horizontal");
    expect(dock().getAttribute("data-side")).toBe("bottom");
    expect(screen.queryByRole("button", { name: /Dock on the right|Dock at the bottom/ })).toBeNull();
    // The setting is kept for wide screens.
    expect(stored().side).toBe("right");
  });

  it("wide screens use the stored right side", () => {
    mockNarrow(false);
    localStorage.setItem(DOCK_KEY, JSON.stringify({ side: "right", bottom: null, right: 400, open: true }));
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(dock().getAttribute("data-side")).toBe("right");
    expect(now()).toBe(400);
  });
});

describe("dock open state", () => {
  const scopeToggle = () => screen.queryByRole("radiogroup", { name: "Event scope" });
  const sideToggle = () => screen.queryByRole("button", { name: /Dock on the right|Dock at the bottom/ });

  it("starts collapsed with no saved pref: no handle, no scope or side toggle", () => {
    localStorage.clear();
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(dock().hasAttribute("data-collapsed")).toBe(true);
    expect(screen.queryByRole("separator", { name: "Resize evidence dock" })).toBeNull();
    expect(scopeToggle()).toBeNull();
    expect(sideToggle()).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Show evidence dock" }).getAttribute("aria-expanded")).toBe("false");
    // Mount writes nothing.
    expect(localStorage.getItem(DOCK_KEY)).toBeNull();
  });

  it("old saved prefs (no `open`) are read, and start collapsed", () => {
    localStorage.setItem(DOCK_KEY, JSON.stringify({ side: "bottom", bottom: 200, right: null }));
    expect(readDockPrefs()).toEqual({ side: "bottom", bottom: 200, right: null, open: false });
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(dock().hasAttribute("data-collapsed")).toBe(true);
    press("d");
    expect(now()).toBe(200);
  });

  it("a saved open pref starts open, with the scope and side toggles", () => {
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(dock().hasAttribute("data-collapsed")).toBe(false);
    expect(handle()).toBeTruthy();
    expect(scopeToggle()).not.toBeNull();
    expect(sideToggle()).not.toBeNull();
  });

  it("every way to open or close saves the choice", () => {
    localStorage.clear();
    const { unmount } = render(<LookHerePlayer recording={recording()} media={{}} />);
    press("d");
    expect(stored().open).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hide evidence dock" }));
    expect(stored().open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Show evidence dock" }));
    expect(stored().open).toBe(true);
    press("d");
    expect(stored().open).toBe(false);
    press("3");
    expect(stored().open).toBe(true);
    press("d");
    unmount();
    render(<LookHerePlayer recording={recording()} media={{}} />);
    expect(dock().hasAttribute("data-collapsed")).toBe(true);
  });

  it("a click on a collapsed tab opens the dock on that tab (also the active tab)", () => {
    localStorage.clear();
    const { unmount } = render(<LookHerePlayer recording={recording()} media={{}} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Network/ }), { button: 0 });
    expect(dock().hasAttribute("data-collapsed")).toBe(false);
    expect(screen.getByRole("tab", { name: /Network/ }).getAttribute("aria-selected")).toBe("true");
    expect(stored().open).toBe(true);
    unmount();
    localStorage.clear();
    render(<LookHerePlayer recording={recording()} media={{}} />);
    // Actions is the active tab: Radix fires no change for it, the click handler opens the dock.
    fireEvent.click(screen.getByRole("tab", { name: /Actions/ }));
    expect(dock().hasAttribute("data-collapsed")).toBe(false);
    expect(screen.getByRole("list", { name: "Actions" })).toBeTruthy();
  });
});
