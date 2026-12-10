import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { RecordingEvent, Mark } from "@lookhere/format/browser";
import { Timeline, activeSegment, buildSegments } from "../src/player/Timeline";
import { TooltipProvider } from "../src/ui/tooltip";

// Counts the class builds of the static layers, so a test can prove they do not re-render per frame.
const layerBuilds = vi.hoisted(() => ({ bar: 0, numbers: 0 }));
vi.mock("@/lib/utils", async (orig) => {
  const real = await orig<typeof import("../src/lib/utils")>();
  return {
    ...real,
    cn: (...args: Parameters<typeof real.cn>) => {
      const out = real.cn(...args);
      if (out.includes("top-1/2 -translate-y-1/2")) layerBuilds.bar++;
      if (out.includes("text-[11px]")) layerBuilds.numbers++;
      return out;
    },
  };
});

const marks: Mark[] = [
  { id: "m2", atMs: 4000, label: "Save", author: "Claude" },
  { id: "m1", atMs: 1000, label: "Open queue settings", author: "Claude" },
];
const errors: RecordingEvent[] = [{ t: 5000, type: "console", level: "error", text: "Boom" } as RecordingEvent];

function setup(t = 0, over: Partial<Parameters<typeof Timeline>[0]> = {}) {
  const seek = vi.fn();
  const props = {
    t,
    duration: 10000,
    playing: false,
    toggle: vi.fn(),
    seek,
    rate: 1,
    setRate: vi.fn(),
    marks,
    errors,
    ...over,
  };
  const r = render(
    <TooltipProvider>
      <Timeline {...props} />
    </TooltipProvider>,
  );
  const rerender = (t2: number) =>
    r.rerender(
      <TooltipProvider>
        <Timeline {...props} t={t2} />
      </TooltipProvider>,
    );
  return { ...r, seek, rerender };
}

describe("buildSegments", () => {
  it("splits at each mark, sorted, with a lead-in segment without number", () => {
    const s = buildSegments(marks, 10000);
    expect(s.map((x) => [x.step, x.startMs, x.endMs])).toEqual([
      [0, 0, 1000],
      [1, 1000, 4000],
      [2, 4000, 10000],
    ]);
  });

  it("a mark at 0 leaves no lead-in; no marks = one plain segment", () => {
    expect(buildSegments([{ ...marks[1]!, atMs: 0 }], 5000).map((x) => x.step)).toEqual([1]);
    expect(buildSegments([], 5000)).toEqual([{ key: "lead", step: 0, startMs: 0, endMs: 5000 }]);
  });

  it("activeSegment picks the last segment that starts at or before t", () => {
    const s = buildSegments(marks, 10000);
    expect(activeSegment(s, 500)).toBe(0);
    expect(activeSegment(s, 1000)).toBe(1);
    expect(activeSegment(s, 9999)).toBe(2);
  });

  it("same-time marks and marks at the end give zero-width segments that never become active", () => {
    const m = (id: string, atMs: number): Mark => ({ id, atMs, label: id, author: "Claude" });
    const s = buildSegments([m("a", 2000), m("b", 2000), m("c", 10000), m("d", 12000)], 10000);
    expect(s.map((x) => [x.key, x.startMs, x.endMs])).toEqual([
      ["lead", 0, 2000],
      ["a", 2000, 2000],
      ["b", 2000, 10000],
      ["c", 10000, 10000],
      ["d", 10000, 10000],
    ]);
    expect(activeSegment(s, 2000)).toBe(2);
    expect(activeSegment(s, 10000)).toBe(2);
  });
});

describe("Timeline", () => {
  it("draws one segment per step, numbers them, and marks the active one", () => {
    const { container } = setup(2000);
    const base = container.querySelectorAll('[data-bar="base"] [data-segment]');
    expect([...base].map((e) => e.getAttribute("data-segment"))).toEqual(["0", "1", "2"]);
    expect(container.querySelector('[data-bar="base"] [data-active]')?.getAttribute("data-segment")).toBe("1");
    expect(screen.getByRole("button", { name: "Step 1 at 0:01: Open queue settings" }).textContent).toBe("1");
    expect(screen.getByRole("button", { name: "Step 2 at 0:04: Save" }).textContent).toBe("2");
  });

  it("segments leave a 2px gap, except the last one", () => {
    const { container } = setup();
    const seg = [...container.querySelectorAll<HTMLElement>('[data-bar="base"] [data-segment]')];
    expect(seg[0]!.style.width).toContain("2px");
    expect(seg[2]!.style.width).toBe("60%");
  });

  it("the played part is a clip on the fill layer", () => {
    const { container, rerender } = setup(2500);
    const played = container.querySelector<HTMLElement>("[data-played]")!;
    expect(played.style.clipPath).toMatch(/inset\(0(px)? 75% 0(px)? 0(px)?\)/);
    rerender(5000);
    expect(played.style.clipPath).toMatch(/inset\(0(px)? 50% 0(px)? 0(px)?\)/);
  });

  it("keeps the slider a11y", () => {
    setup(3000);
    const slider = screen.getByRole("slider");
    expect(slider.getAttribute("aria-valuenow")).toBe("3000");
    expect(slider.closest("[data-lookhere-scrubber]")).toBeTruthy();
  });

  it("a step number seeks to the step start; an error dot seeks to the error", () => {
    const { seek } = setup();
    fireEvent.click(screen.getByRole("button", { name: /^Step 2 at/ }));
    expect(seek).toHaveBeenLastCalledWith(4000);
    fireEvent.click(screen.getByRole("button", { name: "Error at 0:05" }));
    expect(seek).toHaveBeenLastCalledWith(5000);
  });

  it("errors are small dots under the bar", () => {
    const { container } = setup();
    const dot = container.querySelector<HTMLElement>('[data-tick="error"]')!;
    expect(dot.style.left).toBe("50%");
    expect(dot.querySelector(".rounded-full")).toBeTruthy();
  });

  it("hover over a segment shows Step N: label and its time", () => {
    const { getByTestId } = setup();
    const row = getByTestId("timeline").querySelector<HTMLElement>("[data-chapters]")!;
    row.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 40, right: 1000, bottom: 40, x: 0, y: 0, toJSON() {} });
    act(() => {
      row.dispatchEvent(new MouseEvent("pointermove", { clientX: 200, bubbles: true }) as PointerEvent);
    });
    const tip = screen.getAllByTestId("chapter-tooltip")[0]!;
    expect(tip.textContent).toContain("Step 1: Open queue settings");
    expect(tip.textContent).toContain("0:01");
    act(() => {
      row.dispatchEvent(new MouseEvent("pointerleave"));
    });
    expect(screen.queryByTestId("chapter-tooltip")).toBeNull();
  });

  it("the lead-in before step 1 is thinner and quieter than a chapter; the active step is thicker", () => {
    const { container } = setup(1500);
    const lead = container.querySelector('[data-bar="base"] [data-segment="0"]')!;
    const active = container.querySelector('[data-bar="base"] [data-segment="1"]')!;
    const step = container.querySelector('[data-bar="base"] [data-segment="2"]')!;
    expect(lead.className).toMatch(/(^| )h-0\.5( |$)/);
    expect(lead.className).toContain("bg-stage-muted/20");
    expect(step.className).toMatch(/(^| )h-1( |$)/);
    expect(step.className).toContain("bg-stage-muted/35");
    expect(active.className).toMatch(/(^| )h-1\.5( |$)/);
  });

  it("a step number in a narrow segment is only hidden visually: still a focusable button", () => {
    setup();
    const btn = screen.getByRole("button", { name: /^Step 1 at/ });
    expect(btn.className).toContain("opacity-0");
    expect(btn.className).toContain("focus-visible:opacity-100");
    expect(btn.className).not.toMatch(/(^| )hidden( |$)/);
    btn.focus();
    expect(document.activeElement).toBe(btn);
  });

  it("no chapter tooltip over an error dot or below the bar centre", () => {
    const { getByTestId } = setup();
    const row = getByTestId("timeline").querySelector<HTMLElement>("[data-chapters]")!;
    row.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 40, right: 1000, bottom: 40, x: 0, y: 0, toJSON() {} });
    const dot = row.querySelector('[data-tick="error"]')!;
    act(() => {
      dot.dispatchEvent(new MouseEvent("pointermove", { clientX: 500, clientY: 10, bubbles: true }));
    });
    expect(screen.queryByTestId("chapter-tooltip")).toBeNull();
    act(() => {
      row.dispatchEvent(new MouseEvent("pointermove", { clientX: 200, clientY: 30, bubbles: true }));
    });
    expect(screen.queryByTestId("chapter-tooltip")).toBeNull();
    act(() => {
      row.dispatchEvent(new MouseEvent("pointermove", { clientX: 200, clientY: 10, bubbles: true }));
    });
    expect(screen.getAllByTestId("chapter-tooltip")).toHaveLength(1);
  });

  it("a new t inside the same step does not re-render the static layers", () => {
    const { rerender } = setup(2100);
    const bar = layerBuilds.bar;
    const numbers = layerBuilds.numbers;
    expect(bar).toBeGreaterThan(0);
    expect(numbers).toBeGreaterThan(0);
    for (const t of [2200, 2300, 2400, 3900]) rerender(t);
    expect(layerBuilds.bar).toBe(bar);
    expect(layerBuilds.numbers).toBe(numbers);
    rerender(4100); // the active step changes: now they do re-render
    expect(layerBuilds.bar).toBeGreaterThan(bar);
  });
});

describe("Playback settings menu", () => {
  const open = () => fireEvent.keyDown(screen.getByRole("button", { name: "Playback settings" }), { key: "Enter" });

  it("one gear button; the rate shows next to it only when not 1x", () => {
    const { unmount } = setup();
    expect(screen.getByRole("button", { name: "Playback settings" }).textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Playback speed" })).toBeNull();
    unmount();
    setup(0, { rate: 1.5 });
    expect(screen.getByRole("button", { name: "Playback settings" }).textContent).toBe("1.5x");
  });

  it("speed radio items set the rate", () => {
    const setRate = vi.fn();
    setup(0, { setRate });
    open();
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["0.5x", "0.75x", "1x", "1.25x", "1.5x", "2x"]);
    expect(screen.getByRole("menuitemradio", { name: "1x" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "1.5x" }));
    expect(setRate).toHaveBeenCalledWith(1.5);
  });

  it("the checkbox items call their setters, with the key at the right", () => {
    const setSpeedOn = vi.fn();
    const setActionsOn = vi.fn();
    const speed = [{ fromMs: 4000, toMs: 8000, rate: 4, reason: "loading" }];
    const { unmount } = setup(0, { speed, speedOn: false, setSpeedOn, actionsOn: true, setActionsOn });
    open();
    const quiet = screen.getByRole("menuitemcheckbox", { name: "Speed up quiet parts" });
    expect(quiet.getAttribute("aria-keyshortcuts")).toBe("B");
    fireEvent.click(quiet);
    expect(setSpeedOn).toHaveBeenCalledWith(true);
    unmount();
    setup(0, { speed, speedOn: false, setSpeedOn, actionsOn: true, setActionsOn });
    open();
    const actions = screen.getByRole("menuitemcheckbox", { name: "Show actions and cursor" });
    expect(actions.getAttribute("aria-checked")).toBe("true");
    expect(actions.textContent).toContain("A");
    fireEvent.click(actions);
    expect(setActionsOn).toHaveBeenCalledWith(false);
  });

  it("shows Action sounds after Show actions and cursor, and toggles it", () => {
    const setSoundsOn = vi.fn();
    setup(0, { actionsOn: true, setActionsOn: vi.fn(), soundsOn: true, setSoundsOn });
    open();
    const items = screen.getAllByRole("menuitemcheckbox");
    expect(items.map((i) => i.textContent)).toEqual(["Show actions and cursorA", "Action sounds"]);
    const sounds = screen.getByRole("menuitemcheckbox", { name: "Action sounds" });
    expect(sounds.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sounds);
    expect(setSoundsOn).toHaveBeenCalledWith(false);
  });

  it("no Action sounds checkbox when there are no sounds", () => {
    setup(0, { soundsOn: undefined, setSoundsOn: vi.fn() });
    open();
    expect(screen.queryByRole("menuitemcheckbox", { name: "Action sounds" })).toBeNull();
  });

  it("no checkbox items and no separator when the features are absent", () => {
    setup(0, { speed: [{ fromMs: 4000, toMs: 8000, rate: 4, reason: "loading" }], speedOn: true });
    open();
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(6);
    expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("order on the right: Narration, Captions, Playback settings", () => {
    setup(0, { narrationOn: true, setNarrationOn: vi.fn(), captionsOn: true, setCaptionsOn: vi.fn(), actionsOn: true, setActionsOn: vi.fn() });
    const names = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"))
      .filter((n) => n === "Narration" || n === "Captions" || n === "Playback settings" || n === "Actions");
    expect(names).toEqual(["Narration", "Captions", "Playback settings"]);
  });
});
