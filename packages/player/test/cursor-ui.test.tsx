import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { Cursor } from "../src/player/Cursor";
import { cursorTrack } from "../src/player/cursorPath";
import { actionCaptions } from "../src/player/actionCaptions";
import { stepEvidence, stepEvidenceAll, stepWindows } from "../src/player/steps";
import { Panels } from "../src/panels/Panels";
import { makeRecording, view } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

const rect = { x: 100, y: 180, w: 200, h: 40 };
const EVENTS: RecordingEvent[] = [
  { t: 0, type: "action", kind: "move", selector: "", x: 50, y: 60 },
  { t: 400, type: "action", kind: "move", selector: "", x: 120, y: 150 },
  { t: 1000, type: "action", kind: "click", selector: 'button:has-text("Save")', text: "Save", x: 200, y: 200, rect },
  { t: 2000, type: "action", kind: "input", selector: "#name", value: "Blue", rect },
  { t: 2300, type: "action", kind: "move", selector: "", x: 400, y: 400 },
];
const track = cursorTrack(EVENTS, { width: 1920, height: 1080 });

const arrow = (c: ParentNode) => c.querySelector('[data-cursor="arrow"]');
const parts = (c: ParentNode, kind: string) => c.querySelectorAll(`[data-cursor="${kind}"]`).length;

describe("Cursor", () => {
  it("renders the arrow at the path point for t, in video px", () => {
    const { container, rerender } = render(<Cursor track={track} t={1000} width={1920} height={1080} />);
    expect(container.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 1920 1080");
    expect(arrow(container)!.getAttribute("transform")).toMatch(/^translate\(200 200\) scale\(/);
    rerender(<Cursor track={track} t={1100} width={1920} height={1080} />);
    expect(arrow(container)!.getAttribute("transform")).toMatch(/^translate\(200 200\)/);
  });

  it("hidden when the pointer is not in use: long before the click and after the linger", () => {
    const one = cursorTrack([{ t: 5000, type: "action", kind: "click", selector: "b", x: 9, y: 9 }], { width: 1920, height: 1080 });
    const { container, rerender } = render(<Cursor track={one} t={100} width={1920} height={1080} />);
    expect(arrow(container)).toBeNull();
    rerender(<Cursor track={one} t={5000 + 1200 + 250} width={1920} height={1080} />);
    expect(arrow(container)).toBeNull();
    rerender(<Cursor track={one} t={5000} width={1920} height={1080} />);
    expect(arrow(container)).toBeTruthy();
  });

  it("no teal dot at the tip: the arrow is one path", () => {
    const { container } = render(<Cursor track={track} t={1000} width={1920} height={1080} />);
    expect(arrow(container)!.querySelectorAll("circle")).toHaveLength(0);
  });

  it("press: the arrow is smaller right at the click", () => {
    const kAt = (t: number) => {
      const { container, unmount } = render(<Cursor track={track} t={t} width={1920} height={1080} />);
      const k = Number(/scale\(([\d.]+)\)/.exec(arrow(container)!.getAttribute("transform")!)![1]);
      unmount();
      return k;
    };
    expect(kAt(1050) / kAt(1800)).toBeCloseTo(0.9, 5);
  });

  it("click: a ripple at the tip and a flash on the element box, then both go", () => {
    const { container, rerender } = render(<Cursor track={track} t={1100} width={1920} height={1080} />);
    expect(parts(container, "ripple")).toBe(1);
    expect(parts(container, "flash")).toBe(1);
    const ring = container.querySelector('[data-cursor="ripple"] circle')!;
    expect([ring.getAttribute("cx"), ring.getAttribute("cy")]).toEqual(["200", "200"]);
    rerender(<Cursor track={track} t={1600} width={1920} height={1080} />);
    expect(parts(container, "ripple")).toBe(0);
    expect(parts(container, "flash")).toBe(1);
    rerender(<Cursor track={track} t={1950} width={1920} height={1080} />);
    expect(parts(container, "flash")).toBe(0);
  });

  it("input: the field box has an outline while typing", () => {
    const { container, rerender } = render(<Cursor track={track} t={2500} width={1920} height={1080} />);
    expect(parts(container, "field")).toBe(1);
    const box = container.querySelector('[data-cursor="field"] rect')!;
    expect(box.getAttribute("x")).toBe("100");
    expect(box.getAttribute("width")).toBe("200");
    rerender(<Cursor track={track} t={3300} width={1920} height={1080} />);
    expect(parts(container, "field")).toBe(0);
  });

  it("the arrow scales with the video, and is at least 24 css px tall", () => {
    const kAt = (width: number) => {
      const { container, unmount } = render(<Cursor track={track} t={1500} width={width} height={width / 2} />);
      const k = Number(/scale\(([\d.]+)\)/.exec(arrow(container)!.getAttribute("transform")!)![1]);
      unmount();
      return k;
    };
    expect(kAt(2880) / kAt(1440)).toBeCloseTo(2, 5);
    // jsdom has no layout: the svg counts as 960 css px wide, so 1440 video px = 1.5 per css px.
    expect((25.6 * kAt(1440)) / 1.5).toBeCloseTo(24, 5);
  });
});

describe("player: cursor wiring", () => {
  it("shows the cursor in the zoom box under the annotations; the Actions toggle (A) hides it", () => {
    const ex = makeRecording(EVENTS);
    ex.annotations = [{ id: "a1", fromMs: 0, toMs: 5000, shape: "box", rect, author: "Claude" }];
    render(<LookHerePlayer recording={ex} media={{}} />);
    const zoom = screen.getByTestId("video-zoom");
    const cursor = within(zoom).getByTestId("agent-cursor");
    // Below the annotation overlay: it comes first in the zoom box.
    const svgs = Array.from(zoom.querySelectorAll(":scope > svg"));
    expect(svgs.indexOf(cursor as unknown as SVGSVGElement)).toBeLessThan(svgs.length - 1);
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.queryByTestId("agent-cursor")).toBeNull();
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.getByTestId("agent-cursor")).toBeTruthy();
  });

  it("hover-only moves show the cursor, and the Actions toggle (A) hides it", () => {
    const moves = EVENTS.filter((e) => e.type === "action" && e.kind === "move");
    render(<LookHerePlayer recording={makeRecording(moves)} media={{}} />);
    expect(screen.getByTestId("agent-cursor")).toBeTruthy();
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.queryByTestId("agent-cursor")).toBeNull();
  });

  it("no pointer use (scroll only): no cursor layer at all", () => {
    render(<LookHerePlayer recording={makeRecording([{ t: 100, type: "action", kind: "scroll", selector: "window", x: 0, y: 9 }])} media={{}} />);
    expect(screen.queryByTestId("agent-cursor")).toBeNull();
  });
});

describe("moves are not actions", () => {
  it("the Actions tab hides move events (list and badge)", () => {
    render(<Panels recording={makeRecording(EVENTS)} view={view(10_000)} tab={1} />);
    const rows = within(screen.getByRole("list", { name: "Actions" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.textContent).join(" ")).not.toMatch(/move/i);
  });

  it("step evidence does not count moves", () => {
    const windows = stepWindows([{ id: "m1", atMs: 0, label: "One", author: "Claude" }]);
    expect(stepEvidence(windows[0]!, EVENTS, "http://x.test/").actions).toBe(2);
    expect(stepEvidenceAll(windows, EVENTS, "http://x.test/")[0]!.actions).toBe(2);
  });

  it("action captions ignore moves, and a move does not hide a spa caption", () => {
    const caps = actionCaptions(
      [
        { t: 0, type: "action", kind: "move", selector: "", x: 1, y: 1 },
        { t: 3000, type: "action", kind: "move", selector: "", x: 5, y: 5 },
        { t: 3200, type: "navigation", kind: "spa", url: "http://x.test/next" },
      ],
      "http://x.test/",
    );
    expect(caps.map((c) => `${c.verb} ${c.object ?? ""}`.trim())).toEqual(["Moved to /next"]);
  });
});
