import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { Recording, RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { Panels, type PanelScope } from "../src/panels/Panels";
import { DOCK_KEY } from "../src/player/dock";
import { makeRecording, net, view } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

// The player dock starts collapsed; most player tests here start with it open (a saved pref).
const openDock = () => localStorage.setItem(DOCK_KEY, JSON.stringify({ open: true }));
beforeEach(() => localStorage.clear());

const events: RecordingEvent[] = [
  { t: 100, type: "console", level: "error", text: "first boom" },
  { t: 200, type: "action", kind: "click", selector: "#open" },
  net(300, { url: "http://x.test/api/a" }),
  { t: 5100, type: "console", level: "log", text: "second log" },
  net(5200, { url: "http://x.test/api/save", status: 500 }),
  net(5300, { url: "http://x.test/api/late", status: 404 }),
];
const step1: PanelScope = { fromMs: 0, toMs: 5000, label: "step 1" };
const step2: PanelScope = { fromMs: 5000, toMs: Infinity, label: "step 2" };

const rows = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem").map((r) => r.textContent);
const badge = (tab: RegExp) => within(screen.getByRole("tab", { name: tab })).queryByTestId("tab-badge")?.textContent;

describe("dock scope", () => {
  it("This step shows only the rows in the window (open last window too); badges count the scope", () => {
    const { rerender } = render(<Panels recording={makeRecording(events)} view={view(10_000)} tab={2} scope={step1} />);
    expect(rows("Console")).toEqual([expect.stringContaining("first boom")]);
    expect(badge(/Console/)).toBe("1");
    expect(badge(/Network/)).toBeUndefined();
    rerender(<Panels recording={makeRecording(events)} view={view(10_000)} tab={3} scope={step2} />);
    expect(rows("Network")).toEqual([expect.stringContaining("/api/save"), expect.stringContaining("/api/late")]);
    expect(badge(/Network/)).toBe("2");
    expect(badge(/Console/)).toBeUndefined();
  });

  it("the switch moves to All: every row and the full badge counts; Info is never filtered", () => {
    render(<Panels recording={makeRecording(events)} view={view(10_000)} tab={3} scope={step1} />);
    expect(screen.getByRole("radio", { name: "This step" }).getAttribute("data-state")).toBe("on");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Event scope" })).getByRole("radio", { name: "All" }));
    expect(rows("Network")).toHaveLength(3);
    expect(badge(/Network/)).toBe("2");
    expect(badge(/Console/)).toBe("1");
  });

  it("no scope (no steps): no switch, all rows", () => {
    render(<Panels recording={makeRecording(events)} view={view(10_000)} tab={1} />);
    expect(screen.queryByRole("radiogroup", { name: "Event scope" })).toBeNull();
    expect(rows("Actions")).toHaveLength(1);
  });

  it('empty scoped list: "No actions in step N. Show all steps"; the link switches to All', () => {
    const onScopedChange = vi.fn();
    render(<Panels recording={makeRecording(events)} view={view(10_000)} tab={1} scope={step2} onScopedChange={onScopedChange} />);
    const line = screen.getByTestId("scoped-empty");
    expect(line.textContent).toBe("No actions in step 2. Show all steps");
    fireEvent.click(within(line).getByRole("button", { name: "Show all steps" }));
    expect(onScopedChange).toHaveBeenCalledWith(false);
    expect(rows("Actions")).toHaveLength(1);
  });

  it("an empty recording still says so, not the scoped line", () => {
    render(<Panels recording={makeRecording([])} view={view()} tab={1} scope={step1} />);
    expect(screen.queryByTestId("scoped-empty")).toBeNull();
    expect(screen.getByText("No actions recorded.")).toBeTruthy();
  });

  it("collapse hides the content and keeps the tab bar; a tab click opens it again", () => {
    render(<Panels recording={makeRecording(events)} view={view(10_000)} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide evidence dock" }));
    expect(screen.queryByRole("list", { name: "Actions" })).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    // The active tab: Radix fires no change, the click handler opens the dock.
    fireEvent.click(screen.getByRole("tab", { name: /Actions/ }));
    expect(screen.getByRole("list", { name: "Actions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide evidence dock" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Console/ }), { button: 0 });
    expect(screen.getByRole("list", { name: "Console" })).toBeTruthy();
  });
});

function playerRecording(): Recording {
  const ex = makeRecording(events);
  ex.marks = [
    { id: "m1", atMs: 0, label: "Open the queue", author: "Claude" },
    { id: "m2", atMs: 5000, label: "Save the form", author: "Claude" },
  ];
  return ex;
}
const press = (key: string) => act(() => void fireEvent.keyDown(window, { key }));
const dock = () => screen.getByRole("region", { name: "Evidence" });

describe("dock keeps panels mounted", () => {
  it("collapsed and scoped-empty panels stay in the DOM (hidden): aria-controls points at a real panel", () => {
    const { container } = render(<Panels recording={makeRecording(events)} view={view(10_000)} tab={1} scope={step2} />);
    // Behind the scoped-empty line, the Actions panel (its scroll box) is still there, hidden.
    const actions = document.getElementById(screen.getByRole("tab", { name: /Actions/ }).getAttribute("aria-controls")!)!;
    expect(actions.querySelector("[hidden] [data-virtual-scroll]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide evidence dock" }));
    for (const tab of screen.getAllByRole("tab")) {
      const panel = document.getElementById(tab.getAttribute("aria-controls")!);
      expect(panel).not.toBeNull();
      expect(panel!.hidden).toBe(true);
    }
    expect(container.querySelector('[aria-label="Network"]')).not.toBeNull();
  });
});

describe("player header", () => {
  it("counts errors like the Console badge, and first-party failed requests apart", () => {
    render(<LookHerePlayer recording={playerRecording()} media={{}} />);
    const header = screen.getByRole("banner");
    expect(within(header).getByText("1 error")).toBeTruthy();
    expect(within(header).getByText("2 failed requests")).toBeTruthy();
  });

  it("shows the wordmark, the theme button names its action", () => {
    render(<LookHerePlayer recording={playerRecording()} media={{}} />);
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("img", { name: "LookHere" })).toBeTruthy();
    expect(within(header).getByRole("button", { name: /^Switch to (dark|light) theme$/ })).toBeTruthy();
  });
});

describe("player dock", () => {
  it("defaults to This step when the recording has steps; `s` toggles the scope", () => {
    openDock();
    render(<LookHerePlayer recording={playerRecording()} media={{}} />);
    expect(within(dock()).getByRole("radio", { name: "This step" }).getAttribute("data-state")).toBe("on");
    expect(within(dock()).getAllByRole("listitem")).toHaveLength(1);
    press("s");
    expect(within(dock()).getByRole("radio", { name: "This step" }).getAttribute("data-state")).toBe("off");
    press("s");
    expect(within(dock()).getByRole("radio", { name: "This step" }).getAttribute("data-state")).toBe("on");
  });

  it("no steps: no switch, `s` does nothing", () => {
    openDock();
    render(<LookHerePlayer recording={makeRecording(events)} media={{}} />);
    expect(within(dock()).queryByRole("radiogroup", { name: "Event scope" })).toBeNull();
    press("s");
    expect(within(dock()).getAllByRole("listitem")).toHaveLength(1);
  });

  it("`d` collapses and opens the dock; `1`-`5` open it", () => {
    openDock();
    render(<LookHerePlayer recording={playerRecording()} media={{}} />);
    press("d");
    expect(dock().hasAttribute("data-collapsed")).toBe(true);
    expect(within(dock()).queryByRole("list", { name: "Actions" })).toBeNull();
    press("d");
    expect(dock().hasAttribute("data-collapsed")).toBe(false);
    press("d");
    press("2");
    expect(dock().hasAttribute("data-collapsed")).toBe(false);
    expect(within(dock()).getByRole("tab", { name: /Console/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("an evidence chip in the story rail opens its tab (and a collapsed dock)", () => {
    const onTabChange = vi.fn();
    render(<LookHerePlayer recording={playerRecording()} media={{}} onTabChange={onTabChange} />);
    expect(dock().hasAttribute("data-collapsed")).toBe(true);
    const story = screen.getByRole("region", { name: "Steps" });
    fireEvent.click(within(story).getByRole("button", { name: "1 error" }));
    expect(onTabChange).toHaveBeenLastCalledWith(2);
    expect(dock().hasAttribute("data-collapsed")).toBe(false);
    expect(within(dock()).getByRole("tab", { name: /Console/ }).getAttribute("aria-selected")).toBe("true");
    expect(within(dock()).getByText("first boom")).toBeTruthy();
    // The rail has no "N actions" link any more (only red counts).
    expect(within(story).queryByRole("button", { name: /\baction/ })).toBeNull();
  });

  it("the custom panel slot replaces the dock content; `d` does not hide it", () => {
    render(<LookHerePlayer recording={playerRecording()} media={{}} panel={() => <div>custom</div>} />);
    press("d");
    expect(within(dock()).getByText("custom")).toBeTruthy();
    expect(within(dock()).queryByRole("tablist")).toBeNull();
  });
});
