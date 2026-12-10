import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Mark } from "@lookhere/format/browser";
import { Timeline } from "../src/player/Timeline";
import { SpeedBadge } from "../src/player/SpeedBadge";
import { handleShortcut } from "../src/player/shortcuts";
import { TooltipProvider } from "../src/ui/tooltip";

const marks: Mark[] = [{ id: "m1", atMs: 1000, label: "Open queue settings", author: "Claude" }];
const speed = [{ fromMs: 4000, toMs: 8000, rate: 4, reason: "loading" }];

function setup(over: Partial<Parameters<typeof Timeline>[0]> = {}) {
  const setSpeedOn = vi.fn();
  const r = render(
    <TooltipProvider>
      <Timeline
        t={0}
        duration={10_000}
        playing={false}
        toggle={vi.fn()}
        seek={vi.fn()}
        rate={1}
        setRate={vi.fn()}
        marks={marks}
        errors={[]}
        speed={speed}
        speedOn
        setSpeedOn={setSpeedOn}
        {...over}
      />
    </TooltipProvider>,
  );
  return { ...r, setSpeedOn };
}

/** Radix opens the menu on Enter (jsdom has no real pointer events). */
function openSettings() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Playback settings" }), { key: "Enter" });
}

describe("speed-up on the timeline", () => {
  it("draws a hatched band for each sped-up part, on the track and the played copy", () => {
    const { container } = setup();
    const bands = container.querySelectorAll<HTMLElement>("[data-speed='4000-8000']");
    expect(bands).toHaveLength(2);
    expect(bands[0]!.style.left).toBe("40%");
    expect(bands[0]!.style.width).toBe("40%");
    expect(bands[0]!.style.backgroundImage).toContain("repeating-linear-gradient");
  });

  it("no band when off, and no menu item when nothing plays fast", () => {
    const { container, unmount } = setup({ speedOn: false });
    expect(container.querySelector("[data-speed]")).toBeNull();
    openSettings();
    expect(screen.getByRole("menuitemcheckbox", { name: "Speed up quiet parts" }).getAttribute("aria-checked")).toBe("false");
    unmount();
    setup({ speed: [] });
    openSettings();
    expect(screen.queryByRole("menuitemcheckbox", { name: "Speed up quiet parts" })).toBeNull();
  });

  it("the menu item flips the state and shows the saved time; the gear shows no rate at 1x", () => {
    const { setSpeedOn } = setup();
    expect(screen.getByRole("button", { name: "Playback settings" }).textContent).toBe("");
    openSettings();
    const item = screen.getByRole("menuitemcheckbox", { name: "Speed up quiet parts" });
    expect(item.getAttribute("aria-checked")).toBe("true");
    expect(item.textContent).toContain("Saves 0:03");
    fireEvent.click(item);
    expect(setSpeedOn).toHaveBeenCalledWith(false);
  });

  it("hover over a sped-up part says Plays 4x: reason", () => {
    const { getByTestId } = setup();
    const row = getByTestId("timeline").querySelector<HTMLElement>("[data-chapters]")!;
    row.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 40, right: 1000, bottom: 40, x: 0, y: 0, toJSON() {} });
    act(() => {
      row.dispatchEvent(new MouseEvent("pointermove", { clientX: 500, clientY: 10, bubbles: true }));
    });
    expect(screen.getAllByTestId("speed-tooltip")[0]!.textContent).toBe("Plays 4x: loading");
    act(() => {
      row.dispatchEvent(new MouseEvent("pointermove", { clientX: 200, clientY: 10, bubbles: true }));
    });
    expect(screen.queryByTestId("speed-tooltip")).toBeNull();
  });
});

describe("SpeedBadge", () => {
  it("shows 4x only inside a segment", () => {
    const { rerender } = render(<SpeedBadge segment={speed[0]} />);
    expect(screen.getByTestId("speed-badge").textContent).toBe("4x");
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Playing 4x: loading");
    rerender(<SpeedBadge segment={undefined} />);
    expect(screen.queryByTestId("speed-badge")).toBeNull();
  });
});

describe("b shortcut", () => {
  it("toggles speed up quiet parts; does nothing when unset", () => {
    const base = { t: 0, duration: 10_000, marks: [], seek: vi.fn(), toggle: vi.fn(), pause: vi.fn(), setTab: vi.fn() };
    const speedFn = vi.fn();
    const e = () => new KeyboardEvent("keydown", { key: "b", bubbles: true, cancelable: true });
    expect(handleShortcut(e(), { ...base, speed: speedFn })).toBe(true);
    expect(speedFn).toHaveBeenCalledOnce();
    expect(handleShortcut(e(), base)).toBe(false);
  });
});
