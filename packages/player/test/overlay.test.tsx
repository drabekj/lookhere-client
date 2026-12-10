import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import type { Annotation } from "@lookhere/format/browser";
import { Overlay, placeLabels, type PlacedLabel } from "../src/player/Overlay";
import { authorInfo } from "../src/ui/author-chip";

const authorOf = (a: string) => authorInfo(a, { kind: "agent", name: "Claude" });

const box: Annotation = {
  id: "a1",
  fromMs: 1000,
  toMs: 3000,
  shape: "box",
  rect: { x: 100, y: 100, w: 200, h: 50 },
  author: "Claude",
};

function boxesAt(t: number): number {
  const { container, unmount } = render(<Overlay annotations={[box]} t={t} width={1920} height={1080} />);
  const n = container.querySelectorAll('[data-shape="box"]').length;
  unmount();
  return n;
}

describe("Overlay", () => {
  it("overlay shows box only between fromMs and toMs", () => {
    expect(boxesAt(999)).toBe(0);
    expect(boxesAt(1000)).toBe(1);
    expect(boxesAt(2999)).toBe(1);
    expect(boxesAt(3000)).toBe(0);
  });

  it('overlay scales: rect {x:100,y:100,w:200,h:50} on a 1920x1080 video renders inside viewBox "0 0 1920 1080"', () => {
    const { container } = render(<Overlay annotations={[box]} t={1500} width={1920} height={1080} />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 1920 1080");
    const rect = container.querySelector('[data-shape="box"] rect');
    expect(rect?.getAttribute("x")).toBe("100");
    expect(rect?.getAttribute("y")).toBe("100");
    expect(rect?.getAttribute("width")).toBe("200");
    expect(rect?.getAttribute("height")).toBe("50");
  });

  it("each shape gets an author chip: bot for the agent, initials for a human", () => {
    const { container } = render(
      <Overlay annotations={[box, { ...box, id: "a2", author: "ada.lovelace" }]} t={1500} width={1920} height={1080} authorOf={authorOf} />,
    );
    const agent = container.querySelector('[data-annotation="a1"] [data-author-chip]')!;
    expect(agent.getAttribute("data-author-kind")).toBe("agent");
    expect(agent.getAttribute("aria-label")).toBe("Agent: Claude");
    expect(agent.querySelector("title")?.textContent).toBe("Agent: Claude");
    const human = container.querySelector('[data-annotation="a2"] [data-author-chip]')!;
    expect(human.getAttribute("aria-label")).toBe("Human: ada.lovelace");
    expect(human.textContent).toContain("AL");
  });

  it("agent chips show the agent logo (one path), other shows the bot icon", () => {
    const of = (agent: "codex" | "other") => (a: string) => authorInfo(a, { kind: "agent", name: "Claude", agent });
    const svgChip = (agent: "codex" | "other") => {
      const { container, unmount } = render(<Overlay annotations={[box]} t={1500} width={1920} height={1080} authorOf={of(agent)} />);
      const chip = container.querySelector('[data-annotation="a1"] [data-author-chip]')!;
      const out = {
        agent: chip.getAttribute("data-agent"),
        logoClass: chip.querySelector("[data-agent-logo]")?.getAttribute("class"),
        paths: chip.querySelectorAll("[data-agent-logo] path").length,
        circleClass: chip.querySelector("circle")?.getAttribute("class"),
      };
      unmount();
      return out;
    };
    const codex = svgChip("codex");
    expect(codex.agent).toBe("codex");
    expect(codex.paths).toBe(1);
    expect(codex.logoClass).toContain("fill-annotation-chip-ink");
    expect(codex.circleClass).toContain("fill-annotation-chip");
    const other = svgChip("other");
    expect(other.agent).toBe("other");
    expect(other.paths).toBe(0);
  });

  it("text shape (HTML chip) shows the agent logo too", () => {
    const text: Annotation = { ...box, shape: "text", text: "Toggle is off" };
    const { container } = render(<Overlay annotations={[text]} t={1500} width={1920} height={1080} authorOf={authorOf} />);
    const chip = container.querySelector('[data-annotation="a1"] [data-author-chip]')!;
    expect(chip.getAttribute("data-agent")).toBe("claude");
    const logo = chip.querySelector("svg[data-agent-logo]")!;
    expect(logo.getAttribute("fill")).toBe("currentColor");
    expect(logo.querySelectorAll("path")).toHaveLength(1);
  });

  it("no authorOf, no chip", () => {
    const { container } = render(<Overlay annotations={[box]} t={1500} width={1920} height={1080} />);
    expect(container.querySelector("[data-author-chip]")).toBeNull();
  });

  it("box text is its own pill; the chip sits apart at the outer end, right of the box", () => {
    const a: Annotation = { ...box, text: "Required (*)" };
    const { container } = render(<Overlay annotations={[a]} t={1500} width={1920} height={1080} authorOf={authorOf} />);
    const label = container.querySelector('[data-annotation="a1"] [data-label]')!;
    const tag = label.querySelector("[data-tag]")!;
    expect(tag.textContent).toBe("Required (*)");
    expect(tag.querySelector("[data-author-chip]")).toBeNull();
    const m = /translate\(([\d.]+) ([\d.]+)\)/.exec(label.getAttribute("transform")!)!;
    expect(Number(m[1])).toBeGreaterThan(300);
    expect(Number(m[2])).toBe(100);
    // Pill first (next to the box), then the chip after the pill width.
    const pillW = Number(tag.querySelector("rect")!.getAttribute("width"));
    const cx = Number(label.querySelector("[data-author-chip] circle")!.getAttribute("cx"));
    expect(cx).toBeGreaterThan(pillW);
  });

  it("a box without text shows only the chip, outside the box corner", () => {
    const { container } = render(<Overlay annotations={[box]} t={1500} width={1920} height={1080} authorOf={authorOf} />);
    const label = container.querySelector('[data-annotation="a1"] [data-label]')!;
    expect(label.querySelector("[data-tag]")).toBeNull();
    expect(label.querySelector("[data-author-chip]")).not.toBeNull();
    const m = /translate\(([\d.]+) ([\d.]+)\)/.exec(label.getAttribute("transform")!)!;
    expect(Number(m[1])).toBeGreaterThanOrEqual(300);
  });

  it("near the right edge the label goes left of the box, chip at the outer (left) end", () => {
    const a: Annotation = { ...box, text: "Required (*)", rect: { x: 1700, y: 200, w: 210, h: 50 } };
    const { container } = render(<Overlay annotations={[a]} t={1500} width={1920} height={1080} authorOf={authorOf} />);
    const label = container.querySelector('[data-annotation="a1"] [data-label]')!;
    const m = /translate\(([\d.]+) ([\d.]+)\)/.exec(label.getAttribute("transform")!)!;
    expect(Number(m[1])).toBeLessThan(1700);
    expect(Number(m[2])).toBe(200);
    const pillX = /translate\(([\d.]+)/.exec(label.querySelector("[data-tag]")!.getAttribute("transform")!)!;
    expect(Number(pillX[1])).toBeGreaterThan(0);
  });

  const rectOf = (p: PlacedLabel) => ({ x: p.x, y: p.y, w: p.w, h: p.h });
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const inside = (p: PlacedLabel, W: number, H: number) => p.x >= 0 && p.y >= 0 && p.x + p.w <= W && p.y + p.h <= H;
  function expectClear(shapes: Annotation[], W: number, H: number, scale: number) {
    const placed = placeLabels(shapes, () => true, W, H, scale);
    const labels = shapes.map((a) => placed.get(a.id)!);
    labels.forEach((l, i) => {
      expect(inside(l, W, H)).toBe(true);
      shapes.forEach((s) => expect(overlap(rectOf(l), s.rect)).toBe(false));
      labels.forEach((o, j) => i !== j && expect(overlap(rectOf(l), rectOf(o))).toBe(false));
    });
    return labels;
  }

  it("placeLabels: right of the box when free", () => {
    const [l] = expectClear([{ ...box, text: "Required (*)" }], 1920, 1080, 1);
    expect(l).toMatchObject({ x: 306, y: 100, chipSide: "end" });
  });

  it("placeLabels: two boxes stacked 40 px apart, big scale: labels never overlap each other or a box", () => {
    for (const scale of [2, 2.5, 3, 4]) {
      const b1: Annotation = { ...box, id: "b1", text: "Required (*)", rect: { x: 100, y: 100, w: 300, h: 20 } };
      const b2: Annotation = { ...box, id: "b2", text: "Required (*)", rect: { x: 100, y: 160, w: 300, h: 20 } };
      expectClear([b1, b2], 1920, 1080, scale);
      // Same at the right edge, where the right side has no room.
      expectClear([{ ...b1, rect: { ...b1.rect, x: 1600 } }, { ...b2, rect: { ...b2.rect, x: 1600 } }], 1920, 1080, scale);
    }
  });

  it("placeLabels: no free side pushes the right-side label down below the label it hits", () => {
    // Three boxes stacked tight, full width: no left/right room.
    const shapes: Annotation[] = [0, 1, 2].map((i) => ({
      ...box,
      id: `b${i}`,
      text: "Required (*)",
      rect: { x: 0, y: 300 + i * 30, w: 1800, h: 20 },
    }));
    expectClear(shapes, 1920, 1080, 1);
  });

  it("placeLabels: labels stay inside the video, arrow labels too", () => {
    const corner: Annotation = { ...box, text: "Required (*)", rect: { x: 0, y: 0, w: 1920, h: 1080 } };
    const [c] = [...placeLabels([corner], () => true, 1920, 1080, 2).values()];
    expect(inside(c!, 1920, 1080)).toBe(true);
    const arrow: Annotation = { ...box, id: "ar", shape: "arrow", text: "Here", rect: { x: 10, y: 5, w: 300, h: 200 } };
    const a = placeLabels([arrow], () => true, 1920, 1080, 2).get("ar")!;
    expect(inside(a, 1920, 1080)).toBe(true);
  });

  it("a11y: each shape is a named group; no shapes = hidden svg", () => {
    const { container, rerender } = render(<Overlay annotations={[{ ...box, text: "Required (*)" }]} t={1500} width={1920} height={1080} />);
    const g = container.querySelector('[data-annotation="a1"]')!;
    expect(g.getAttribute("role")).toBe("group");
    expect(g.getAttribute("aria-label")).toBe("Required (*)");
    rerender(<Overlay annotations={[box]} t={1500} width={1920} height={1080} />);
    expect(container.querySelector('[data-annotation="a1"]')!.getAttribute("aria-label")).toBe("box");
    rerender(<Overlay annotations={[box]} t={0} width={1920} height={1080} />);
    expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("halo: box gets a white underlay stroke", () => {
    const { container } = render(<Overlay annotations={[box]} t={1500} width={1920} height={1080} />);
    expect(container.querySelector('[data-shape="box"] .stroke-annotation-halo')).not.toBeNull();
  });

  it("two active spotlights draw one dim layer with a clear hole for each rect", () => {
    const s1: Annotation = { ...box, id: "s1", shape: "spotlight", rect: { x: 100, y: 100, w: 200, h: 50 }, text: "First" };
    const s2: Annotation = { ...box, id: "s2", shape: "spotlight", rect: { x: 250, y: 120, w: 300, h: 80 } };
    const { container } = render(<Overlay annotations={[s1, s2]} t={1500} width={1920} height={1080} />);
    const dims = container.querySelectorAll("[data-spotlight-dim]");
    expect(dims.length).toBe(1);
    expect(container.querySelectorAll("mask").length).toBe(1);
    const holes = [...container.querySelectorAll('mask rect[fill="black"]')].map((r) =>
      ["x", "y", "width", "height"].map((k) => r.getAttribute(k)).join(","),
    );
    expect(holes).toEqual(["100,100,200,50", "250,120,300,80"]);
    // The dim layer goes under every shape, and each spotlight keeps its outline and tag.
    expect(container.querySelector("svg")!.firstElementChild!.hasAttribute("data-spotlight-dim")).toBe(true);
    expect(container.querySelectorAll('[data-shape="spotlight"]').length).toBe(2);
    expect(container.querySelector('[data-annotation="s1"] [data-tag]')?.textContent).toBe("First");
  });

  it("no spotlight, no dim layer", () => {
    const { container } = render(<Overlay annotations={[box]} t={1500} width={1920} height={1080} />);
    expect(container.querySelector("[data-spotlight-dim]")).toBeNull();
  });
});
