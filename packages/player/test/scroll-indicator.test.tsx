import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { Manifest, RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { ScrollIndicator } from "../src/player/ScrollIndicator";
import { INTRO_FADE_MS, INTRO_HOLD_MAX_MS, IntroCard, introCoverEndMs, introOf, useIntro, type IntroState } from "../src/player/IntroCard";
import {
  SCROLL_FADE_MS,
  SCROLL_LINGER_MS,
  SCROLL_MIN_MS,
  SCROLL_PULSE_MS,
  scrollAt,
  scrollEndMs,
  scrollGestures,
  type ScrollGesture,
} from "../src/player/scrollTrack";
import { makeRecording } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

type Scroll = Partial<Extract<RecordingEvent, { type: "action" }>> & { t: number };
const scroll = (s: Scroll): RecordingEvent => ({ type: "action", kind: "scroll", selector: "#list", ...s });

describe("scrollGestures", () => {
  it("1.4.0 scroll: direction from fromY to y, its own duration", () => {
    const g = scrollGestures([scroll({ t: 1000, fromX: 0, fromY: 100, x: 0, y: 400, durMs: 500 })]);
    expect(g).toEqual([{ t: 1000, durMs: 500, axis: "y", dir: 1 }]);
    const up = scrollGestures([scroll({ t: 1000, fromX: 0, fromY: 400, x: 0, y: 100, durMs: 500 })]);
    expect(up[0]!.dir).toBe(-1);
  });

  it("horizontal when |dx| > |dy|", () => {
    const g = scrollGestures([scroll({ t: 0, fromX: 300, fromY: 0, x: 0, y: 20, durMs: 100 })]);
    expect(g[0]).toMatchObject({ axis: "x", dir: -1 });
  });

  it("a jump with no known start (fromY == y, durMs 0) is a still gesture: a pulse, no direction", () => {
    expect(scrollGestures([scroll({ t: 0, fromX: 0, fromY: 1753, x: 0, y: 1753, durMs: 0 })])).toEqual([
      { t: 0, durMs: 0, axis: "y", dir: 0 },
    ]);
  });

  it("old recordings: start = the end of the scroll before (0 first); close events join", () => {
    const g = scrollGestures([
      scroll({ t: 1000, x: 0, y: 200 }),
      scroll({ t: 1200, x: 0, y: 500 }),
      // Far later and back up: a new gesture.
      scroll({ t: 5000, x: 0, y: 100 }),
    ]);
    expect(g).toEqual([
      { t: 1000, durMs: 200, axis: "y", dir: 1 },
      { t: 5000, durMs: 0, axis: "y", dir: -1 },
    ]);
  });

  it("old recordings: each scroll target keeps its own last position", () => {
    const g = scrollGestures([
      scroll({ t: 0, selector: "#a", x: 0, y: 900 }),
      scroll({ t: 3000, selector: "#b", x: 0, y: 100 }),
    ]);
    expect(g.map((x) => x.dir)).toEqual([1, 1]);
  });

  it("ignores other actions", () => {
    expect(scrollGestures([{ t: 0, type: "action", kind: "click", selector: "b", x: 1, y: 2 }])).toEqual([]);
  });
});

describe("scrollAt", () => {
  const long: ScrollGesture = { t: 1000, durMs: 600, axis: "y", dir: 1 };
  const short: ScrollGesture = { t: 1000, durMs: 100, axis: "y", dir: 1 };

  it("window: t .. t + max(durMs, min) + linger", () => {
    expect(scrollEndMs(long)).toBe(1000 + 600 + SCROLL_LINGER_MS);
    expect(scrollEndMs(short)).toBe(1000 + SCROLL_MIN_MS + SCROLL_LINGER_MS);
    expect(scrollAt([long], 999)).toBeUndefined();
    expect(scrollAt([long], 1000)).toBeDefined();
    expect(scrollAt([long], scrollEndMs(long))).toBeUndefined();
  });

  it("progress goes 0 -> 1 over the slide, then holds through the linger", () => {
    expect(scrollAt([long], 1000)!.progress).toBe(0);
    const mid = scrollAt([long], 1300)!.progress;
    expect(mid).toBeGreaterThan(0.5);
    expect(mid).toBeLessThan(1);
    expect(scrollAt([long], 1600)!.progress).toBe(1);
    expect(scrollAt([long], 1800)!.progress).toBe(1);
    // A short gesture still slides over the minimum time.
    expect(scrollAt([short], 1100)!.progress).toBeLessThan(1);
  });

  it("fades in and out over the fade time", () => {
    expect(scrollAt([long], 1000)!.opacity).toBe(0);
    expect(scrollAt([long], 1000 + SCROLL_FADE_MS / 2)!.opacity).toBeCloseTo(0.5);
    expect(scrollAt([long], 1400)!.opacity).toBe(1);
    expect(scrollAt([long], scrollEndMs(long) - SCROLL_FADE_MS / 2)!.opacity).toBeCloseTo(0.5);
  });

  it("the latest active gesture wins; direction and axis come from it", () => {
    const later: ScrollGesture = { t: 1200, durMs: 300, axis: "x", dir: -1 };
    expect(scrollAt([long, later], 1300)).toMatchObject({ axis: "x", dir: -1 });
    expect(scrollAt([long, later], 1100)).toMatchObject({ axis: "y", dir: 1 });
  });

  it("still gesture: a short pulse (fade in and out), no slide", () => {
    const still: ScrollGesture = { t: 1000, durMs: 0, axis: "y", dir: 0 };
    expect(scrollEndMs(still)).toBe(1000 + SCROLL_PULSE_MS);
    expect(scrollAt([still], 1000 + SCROLL_PULSE_MS / 2)).toMatchObject({ dir: 0, progress: 0.5, opacity: 1 });
    expect(scrollAt([still], 1000 + SCROLL_FADE_MS / 2)!.opacity).toBeCloseTo(0.5);
    expect(scrollAt([still], 1000 + SCROLL_PULSE_MS)).toBeUndefined();
  });

  it("reduced motion: no slide (thumb at the far end), only the fade", () => {
    expect(scrollAt([long], 1000, true)!.progress).toBe(1);
    expect(scrollAt([long], 1300, true)!.progress).toBe(1);
    expect(scrollAt([long], 1000 + SCROLL_FADE_MS / 2, true)!.opacity).toBeCloseTo(0.5);
  });
});

describe("ScrollIndicator", () => {
  afterEach(() => vi.unstubAllGlobals());
  const thumb = () => screen.getByTestId("scroll-indicator").querySelector<HTMLElement>("[data-slot=scroll-thumb]")!;

  it("vertical: thin track at the right edge, thumb slides down", () => {
    const g: ScrollGesture[] = [{ t: 0, durMs: 400, axis: "y", dir: 1 }];
    const { rerender } = render(<ScrollIndicator gestures={g} t={50} />);
    const el = screen.getByTestId("scroll-indicator");
    expect(el.dataset.axis).toBe("y");
    expect(el.className).toContain("right-2");
    const top0 = parseFloat(thumb().style.top);
    rerender(<ScrollIndicator gestures={g} t={400} />);
    expect(parseFloat(thumb().style.top)).toBeGreaterThan(top0);
    expect(parseFloat(thumb().style.top)).toBeCloseTo(70);
  });

  it("up: thumb ends at the top", () => {
    render(<ScrollIndicator gestures={[{ t: 0, durMs: 400, axis: "y", dir: -1 }]} t={400} />);
    expect(parseFloat(thumb().style.top)).toBeCloseTo(0);
  });

  it("horizontal: at the bottom edge, thumb moves with left", () => {
    render(<ScrollIndicator gestures={[{ t: 0, durMs: 400, axis: "x", dir: 1 }]} t={400} />);
    const el = screen.getByTestId("scroll-indicator");
    expect(el.className).toContain("bottom-2");
    expect(parseFloat(thumb().style.left)).toBeCloseTo(70);
  });

  it("calm look: no glow, no glass", () => {
    render(<ScrollIndicator gestures={[{ t: 0, durMs: 400, axis: "y", dir: 1 }]} t={200} />);
    const html = screen.getByTestId("scroll-indicator").outerHTML;
    expect(html).not.toMatch(/blur|shadow|glow/);
  });

  it("reduced motion: the thumb does not move", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
    const g: ScrollGesture[] = [{ t: 0, durMs: 400, axis: "y", dir: 1 }];
    const { rerender } = render(<ScrollIndicator gestures={g} t={100} />);
    const a = thumb().style.top;
    rerender(<ScrollIndicator gestures={g} t={500} />);
    expect(thumb().style.top).toBe(a);
  });

  it("still gesture: thumb sits in the middle and does not move", () => {
    const g: ScrollGesture[] = [{ t: 0, durMs: 0, axis: "y", dir: 0 }];
    const { rerender } = render(<ScrollIndicator gestures={g} t={100} />);
    expect(screen.getByTestId("scroll-indicator").dataset.dir).toBe("none");
    expect(parseFloat(thumb().style.top)).toBeCloseTo(35);
    rerender(<ScrollIndicator gestures={g} t={300} />);
    expect(parseFloat(thumb().style.top)).toBeCloseTo(35);
  });

  it("nothing outside a gesture", () => {
    render(<ScrollIndicator gestures={[{ t: 0, durMs: 400, axis: "y", dir: 1 }]} t={2000} />);
    expect(screen.queryByTestId("scroll-indicator")).toBeNull();
  });
});

describe("player: scroll indicator wiring", () => {
  // `l` jumps to 5000, inside this gesture.
  const EVENTS = [scroll({ t: 4900, fromX: 0, fromY: 0, x: 0, y: 600, durMs: 600 })];

  it("shows in the video frame (outside the zoom box) during the scroll; the Actions toggle (A) hides it", () => {
    render(<LookHerePlayer recording={makeRecording(EVENTS)} media={{}} />);
    expect(screen.queryByTestId("scroll-indicator")).toBeNull();
    fireEvent.keyDown(window, { key: "l" });
    const el = screen.getByTestId("scroll-indicator");
    expect(screen.getByTestId("video-zoom").contains(el)).toBe(false);
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.queryByTestId("scroll-indicator")).toBeNull();
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.getByTestId("scroll-indicator")).toBeTruthy();
  });

  it("hidden while the intro card shows", () => {
    const ex = makeRecording([scroll({ t: 100, fromX: 0, fromY: 0, x: 0, y: 600, durMs: 600 })]);
    ex.manifest = { ...ex.manifest, kind: "bug", intro: { text: "Bug report: Save fails.", durMs: 3000 } } as Manifest;
    render(<LookHerePlayer recording={ex} media={{}} />);
    fireEvent.keyDown(window, { key: "." });
    fireEvent.keyDown(window, { key: "." });
    fireEvent.keyDown(window, { key: "." });
    fireEvent.keyDown(window, { key: "." });
    expect(screen.getByTestId("intro-card")).toBeTruthy();
    expect(screen.queryByTestId("scroll-indicator")).toBeNull();
  });
});

describe("IntroCard cover", () => {
  const ex = makeRecording([]);
  ex.manifest = { ...ex.manifest, kind: "bug", intro: { text: "Bug report: Save fails.", durMs: 3000 } } as Manifest;
  const intro = introOf(ex.manifest)!;
  const state = (phase: IntroState["phase"]): IntroState => ({ intro, phase, dismiss: () => {} });

  it("covers the video fully with the opaque stage color, not a see-through dim", () => {
    render(<IntroCard state={state("show")} />);
    const card = screen.getByTestId("intro-card");
    expect(card.className).toContain("inset-0");
    expect(card.className).toMatch(/(^|\s)bg-stage(\s|$)/);
    expect(card.className).not.toContain("bg-overlay-dim");
  });

  it("the cover fades out with the card when the intro ends", () => {
    render(<IntroCard state={state("leave")} />);
    const card = screen.getByTestId("intro-card");
    expect(card.className).toContain("opacity-0");
    expect(card.className).toContain("transition-opacity");
  });
});

describe("intro cover hold", () => {
  const load = (t: number): RecordingEvent => ({ t, type: "navigation", kind: "load", url: "http://x.test/" });

  it("holds until the first page load after the start, when it comes soon after the intro", () => {
    expect(introCoverEndMs(5000, [load(5419)])).toBe(5419);
    expect(introCoverEndMs(5000, [load(5000 + INTRO_HOLD_MAX_MS)])).toBe(5000 + INTRO_HOLD_MAX_MS);
  });

  it("falls back to the intro end: no load, a load too late, or a load before the intro end", () => {
    expect(introCoverEndMs(5000, [])).toBe(5000);
    expect(introCoverEndMs(5000, [load(5000 + INTRO_HOLD_MAX_MS + 1)])).toBe(5000);
    expect(introCoverEndMs(5000, [load(0), load(3000)])).toBe(5000);
    expect(introCoverEndMs(5000, [{ t: 5200, type: "navigation", kind: "spa", url: "http://x.test/a" }])).toBe(5000);
  });

  it("useIntro: show, then hold (card gone, cover stays), then leave", () => {
    const ex = makeRecording([]);
    const m = { ...ex.manifest, kind: "bug", intro: { text: "Bug report: Save fails.", durMs: 5000 } } as Manifest;
    const events = [load(5419)];
    const { result, rerender } = renderHook(({ t }) => useIntro(m, t, undefined, events), { initialProps: { t: 4999 } });
    expect(result.current.phase).toBe("show");
    rerender({ t: 5000 });
    expect(result.current.phase).toBe("hold");
    rerender({ t: 5418 });
    expect(result.current.phase).toBe("hold");
    rerender({ t: 5419 });
    expect(result.current.phase).toBe("leave");
    rerender({ t: 5419 + INTRO_FADE_MS });
    expect(result.current.phase).toBeUndefined();
  });

  it("hold phase: the cover stays opaque, the card fades", () => {
    const ex = makeRecording([]);
    ex.manifest = { ...ex.manifest, kind: "bug", intro: { text: "Bug report: Save fails.", durMs: 3000 } } as Manifest;
    render(<IntroCard state={{ intro: introOf(ex.manifest)!, phase: "hold", dismiss: () => {} }} />);
    const cover = screen.getByTestId("intro-card");
    expect(cover.className).toContain("opacity-100");
    expect(cover.querySelector<HTMLElement>("[data-slot=intro-panel]")!.className).toContain("opacity-0");
  });
});

describe("player: video hidden under the opaque cover", () => {
  it("the video is invisible while the cover is opaque, visible again when it fades", () => {
    const ex = makeRecording([]);
    ex.manifest = { ...ex.manifest, kind: "bug", intro: { text: "Bug report: Save fails.", durMs: 3000 } } as Manifest;
    const { container } = render(<LookHerePlayer recording={ex} media={{ video: "v.mp4" }} />);
    expect(container.querySelector("video")!.className).toContain("invisible");
    fireEvent.click(screen.getByTestId("intro-card"));
    expect(container.querySelector("video")!.className).not.toContain("invisible");
  });
});
