import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { ActionCaptions, TRAIL_OPACITY } from "../src/player/ActionChip";
import { actionCaptions } from "../src/player/actionCaptions";
import { addressText, typedNavTimeline } from "../src/player/typedNav";

const S = 5000;
const URL_ = "https://app.test/queues/27/settings/fields";
const EVENTS: RecordingEvent[] = [
  { t: 2000, type: "action", kind: "click", selector: 'button:has-text("Save")', text: "Save", x: 1, y: 2 },
  { t: 5300, type: "navigation", kind: "load", url: URL_, cause: "typed", startT: S },
  { t: 9000, type: "navigation", kind: "load", url: "https://app.test/b", cause: "link" },
];
const navs = typedNavTimeline(EVENTS);
const caps = actionCaptions(EVENTS, URL_, { typedPill: true });
const full = addressText(URL_);
const pill = () => screen.getByTestId("address-pill");
const text = () => screen.getByTestId("address-text").textContent;

afterEach(() => vi.unstubAllGlobals());

describe("address pill (typed URL)", () => {
  it("replaces the Opened chip and the page change sweep for a typed load", () => {
    expect(caps.map((c) => c.verb)).toEqual(["Clicked", "Page loaded:"]);
    render(<ActionCaptions caps={caps} navs={navs} t={S + 100} />);
    expect(pill()).toBeTruthy();
    expect(screen.queryByTestId("action-caption")).toBeNull();
    expect(screen.queryByTestId("nav-cue")).toBeNull();
  });

  it("types the URL in step with the keys, then submits at S", () => {
    const keys = navs[0]!.keys;
    const { rerender } = render(<ActionCaptions caps={caps} navs={navs} t={keys[0]!.t} />);
    expect(pill().dataset.phase).toBe("typing");
    expect(full.startsWith(text()!)).toBe(true);
    expect(text()!.length).toBeLessThan(full.length);
    rerender(<ActionCaptions caps={caps} navs={navs} t={keys.at(-1)!.t} />);
    expect(text()).toBe(full);
    rerender(<ActionCaptions caps={caps} navs={navs} t={S} />);
    expect(pill().dataset.phase).toBe("submitted");
    expect(text()).toBe(full);
    expect(pill().querySelector("[data-slot=enter-key]")).toBeTruthy();
  });

  it("the click chip before it stays under it as the dimmed trail", () => {
    render(<ActionCaptions caps={caps} navs={navs} t={navs[0]!.keys[2]!.t} />);
    // The click chip ended (3800) less than TRAIL_GAP_MS before the typing started.
    const trail = screen.getByTestId("action-trail");
    expect(trail.textContent).toContain("Clicked");
    expect(trail.style.opacity).toBe(String(TRAIL_OPACITY));
    expect(pill()).toBeTruthy();
  });

  it("same look as the action chip: pill, scrim, ring, no glow or glass", () => {
    render(<ActionCaptions caps={caps} navs={navs} t={S + 100} />);
    const cls = pill().className;
    for (const c of ["rounded-md", "bg-stage-scrim", "ring-1", "ring-stage-line", "text-[length:var(--act-fs)]"]) expect(cls).toContain(c);
    expect(pill().outerHTML).not.toMatch(/blur|shadow|glow|backdrop/);
    expect(screen.getByTestId("address-text").className).toContain("font-mono");
  });

  it("gone after the hold and fade; a later chip shows as usual", () => {
    render(<ActionCaptions caps={caps} navs={navs} t={9100} />);
    expect(screen.queryByTestId("address-pill")).toBeNull();
    expect(screen.getByTestId("action-caption").textContent).toContain("Page loaded:");
  });

  it("screen readers get the full URL once: aria-label on the pill, typed text hidden", () => {
    render(<ActionCaptions caps={caps} navs={navs} t={navs[0]!.keys[0]!.t} />);
    expect(pill().getAttribute("aria-label")).toBe(`Opened ${full}`);
    expect(screen.getByTestId("address-text").getAttribute("aria-hidden")).toBe("true");
  });

  it("reduced motion: no typing, full URL at S", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
    const { rerender } = render(<ActionCaptions caps={caps} navs={navs} t={S - 50} />);
    expect(screen.queryByTestId("address-pill")).toBeNull();
    rerender(<ActionCaptions caps={caps} navs={navs} t={S} />);
    expect(text()).toBe(full);
    expect(pill().style.transform).toBe("");
  });
});
