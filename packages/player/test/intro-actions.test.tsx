import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { RecordingEvent, Manifest } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { ActionCaptions, EXIT_MS, TRAIL_OPACITY } from "../src/player/ActionChip";
import { actionCaptions, type ActionCaption } from "../src/player/actionCaptions";
import { CaptionStack } from "../src/player/Captions";
import { INTRO_DEFAULT_MS, INTRO_FADE_MS, IntroCard, introOf, introSentence, useIntro, type IntroState } from "../src/player/IntroCard";
import { Video } from "../src/player/Video";
import { TooltipProvider } from "../src/ui/tooltip";
import { handleShortcut, type ShortcutContext } from "../src/player/shortcuts";
import { makeRecording } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

const EVENTS: RecordingEvent[] = [
  { t: 0, type: "navigation", kind: "load", url: "http://x.test/items", cause: "typed" },
  { t: 5200, type: "action", kind: "click", selector: 'button:has-text("Save")', text: "Save", x: 1, y: 2 },
  { t: 5800, type: "action", kind: "input", selector: "#password", value: "•••", masked: true },
];

const VTT = `WEBVTT

00:00:00.000 --> 00:00:09.000
Saving the item now
`;

function withManifest(over: Partial<Manifest>, events: RecordingEvent[] = EVENTS) {
  const ex = makeRecording(events);
  ex.manifest = { ...ex.manifest, ...over };
  return ex;
}

describe("ActionCaptions", () => {
  const caps = actionCaptions(EVENTS, "http://x.test/");

  it("shows the chip inside its time, nothing outside", () => {
    const { rerender } = render(<ActionCaptions caps={caps} t={5300} />);
    const chip = screen.getByTestId("action-caption");
    expect(chip.textContent).toBe('Clicked"Save"');
    expect(chip.dataset.icon).toBe("click");
    rerender(<ActionCaptions caps={caps} t={3000} />);
    expect(screen.queryByTestId("action-caption")).toBeNull();
  });

  it("masked input: names the field, never the value", () => {
    render(<ActionCaptions caps={caps} t={6000} />);
    const chip = screen.getByTestId("action-caption");
    expect(chip.textContent).toBe("Typed intopassword");
    expect(chip.textContent).not.toContain("•");
  });
});

describe("CaptionStack", () => {
  it("action lane is outside the bottom stack; the subtitle band is a fixed slot", () => {
    const { container } = render(<CaptionStack actions={<span data-testid="a">A</span>} subtitles={<span data-testid="s">S</span>} />);
    const stack = screen.getByTestId("caption-stack");
    const lane = container.querySelector<HTMLElement>("[data-slot=action-slot]")!;
    const band = stack.querySelector<HTMLElement>("[data-slot=subtitle-band]")!;
    expect(stack.contains(lane)).toBe(false);
    expect(lane.contains(screen.getByTestId("a"))).toBe(true);
    expect(band.contains(screen.getByTestId("s"))).toBe(true);
    expect(band.contains(screen.getByTestId("a"))).toBe(false);
    // Lane: own absolute layer over the frame, no pointer. Band: fixed height at the bottom.
    expect(lane.className).toMatch(/\babsolute\b.*\binset-0\b/);
    expect(lane.className).toContain("pointer-events-none");
    expect(lane.className).toContain("z-20");
    expect(stack.className).toContain("bottom-[6%]");
    expect(band.className).toMatch(/\bh-\[/);
  });

  it("keeps the band and the lane when nothing shows", () => {
    const { container } = render(<CaptionStack />);
    expect(screen.getByTestId("caption-stack").children).toHaveLength(1);
    expect(container.querySelector("[data-slot=action-slot]")).toBeTruthy();
  });
});

describe("ActionCaptions: trail, motion, page change cue", () => {
  const cap = (t: number, until: number, icon: ActionCaption["icon"], verb: string, object?: string): ActionCaption => ({ t, until, icon, verb, object });

  it("chip sits in the top lane, centered", () => {
    render(<ActionCaptions caps={[cap(0, 1800, "click", "Clicked", '"Save"')]} t={100} />);
    const col = screen.getByTestId("action-caption").parentElement!;
    expect(col.className).toContain("top-[2%]");
    expect(col.className).toContain("items-center");
  });

  it("fast actions: the one before stays under, dimmed; max 2 chips", () => {
    const caps = [cap(0, 500, "click", "Clicked", "a"), cap(500, 1000, "click", "Clicked", "b"), cap(1000, 2800, "open", "Opened", "x.test")];
    render(<ActionCaptions caps={caps} t={1100} />);
    const now = screen.getByTestId("action-caption");
    const old = screen.getByTestId("action-trail");
    expect(now.textContent).toBe("Openedx.test");
    expect(old.textContent).toBe("Clickedb");
    expect(old.style.opacity).toBe(String(TRAIL_OPACITY));
    expect(old.className).toContain("*0.9");
    expect(old.className).not.toContain("lh-chip-in");
    expect(now.className).toContain("lh-chip-in");
    // The current chip comes first (on top).
    expect(now.compareDocumentPosition(old) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelectorAll("[data-icon]")).toHaveLength(2);
  });

  it("no trail after a long gap", () => {
    render(<ActionCaptions caps={[cap(0, 1800, "click", "Clicked", "a"), cap(4000, 5800, "click", "Clicked", "b")]} t={4100} />);
    expect(screen.queryByTestId("action-trail")).toBeNull();
  });

  it("fades out in the last EXIT_MS before until", () => {
    const caps = [cap(0, 1800, "click", "Clicked", "a")];
    const { rerender } = render(<ActionCaptions caps={caps} t={1000} />);
    expect(screen.getByTestId("action-caption").style.opacity).toBe("1");
    rerender(<ActionCaptions caps={caps} t={1800 - EXIT_MS / 2} />);
    expect(Number(screen.getByTestId("action-caption").style.opacity)).toBeCloseTo(0.5);
    rerender(<ActionCaptions caps={caps} t={1799} />);
    expect(Number(screen.getByTestId("action-caption").style.opacity)).toBeLessThan(0.05);
  });

  it("cut short by the next caption: fades only to the trail look", () => {
    const caps = [cap(0, 500, "click", "Clicked", "a"), cap(500, 2300, "click", "Clicked", "b")];
    render(<ActionCaptions caps={caps} t={499} />);
    expect(Number(screen.getByTestId("action-caption").style.opacity)).toBeCloseTo(TRAIL_OPACITY, 1);
  });

  it("icon motion: data-icon and a one-shot class per kind", () => {
    const one = (c: ActionCaption) => {
      const r = render(<ActionCaptions caps={[c]} t={c.t + 10} />);
      const chip = screen.getByTestId("action-caption");
      const out = { icon: chip.dataset.icon, chip };
      return { ...out, unmount: r.unmount };
    };
    let r = one(cap(0, 1800, "click", "Clicked", "a"));
    expect(r.icon).toBe("click");
    expect(r.chip.querySelector("path")!.getAttribute("class")).toContain("lh-press");
    expect(r.chip.querySelector("[data-slot=click-ring]")!.getAttribute("class")).toContain("text-stage-accent");
    r.unmount();
    r = one(cap(0, 1800, "open", "Opened", "x.test"));
    expect(r.chip.querySelector("[data-slot=load-line]")!.className).toContain("lh-load");
    r.unmount();
    r = one(cap(0, 1800, "type", "Typed into", "email"));
    expect(r.chip.querySelector("[data-slot=caret]")!.className).toContain("lh-caret");
    expect(r.chip.textContent).toBe("Typed intoemail");
    r.unmount();
    for (const [icon, cls] of [["back", "lh-nudge-left"], ["forward", "lh-nudge-right"], ["reload", "lh-turn"], ["enter", "lh-key"], ["key", "lh-key"]] as const) {
      r = one(cap(0, 1800, icon, "X"));
      expect(r.icon).toBe(icon);
      expect(r.chip.querySelector("[data-slot=action-icon]")!.getAttribute("class")).toContain(cls);
      r.unmount();
    }
  });

  it("page change cue: once for a navigation, not for a click", () => {
    const { rerender } = render(<ActionCaptions caps={[cap(0, 1800, "open", "Moved to", "/items")]} t={10} />);
    const cue = screen.getByTestId("nav-cue");
    expect(cue.getAttribute("aria-hidden")).toBe("true");
    expect(cue.className).toContain("lh-sweep");
    expect(cue.className).toContain("top-0");
    for (const icon of ["back", "forward", "reload"] as const) {
      rerender(<ActionCaptions caps={[cap(0, 1800, icon, "X")]} t={10} />);
      expect(screen.getByTestId("nav-cue")).toBeTruthy();
    }
    rerender(<ActionCaptions caps={[cap(0, 1800, "click", "Clicked", "a")]} t={10} />);
    expect(screen.queryByTestId("nav-cue")).toBeNull();
  });

  it("player: no address pill and no chip while the intro shows or when actions are off", () => {
    // The first load is a typed URL: the address pill shows it (no "Opened" chip, no sweep).
    render(<LookHerePlayer recording={withManifest({ kind: "bug" })} media={{}} />);
    expect(screen.queryByTestId("address-pill")).toBeNull();
    fireEvent.click(screen.getByTestId("intro-card"));
    expect(screen.getByTestId("address-pill")).toBeTruthy();
    expect(screen.queryByTestId("nav-cue")).toBeNull();
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.queryByTestId("address-pill")).toBeNull();
    expect(screen.queryByTestId("action-caption")).toBeNull();
  });
});

describe("introOf", () => {
  it("stored intro: text without the kind prefix", () => {
    const m = withManifest({ kind: "feature", intro: { text: "Feature idea: Bulk edit for items.", durMs: 2800 } }).manifest;
    expect(introOf(m)).toMatchObject({ kind: "feature", text: "Bulk edit for items.", durMs: 2800, agent: { name: "Claude", id: "claude" } });
  });

  it("kind but no intro: text from the title, default length", () => {
    const m = withManifest({ kind: "bug" }).manifest;
    expect(introOf(m)).toMatchObject({ kind: "bug", text: "Save fails with 500.", durMs: INTRO_DEFAULT_MS });
  });

  it("expected and actual come from the first mark that has them", () => {
    const m = withManifest({ kind: "bug", intro: { text: "Bug report: Save fails.", durMs: 3000 } }).manifest;
    const marks = [
      { id: "m0", atMs: 0, label: "Open", author: "agent:Claude" },
      { id: "m1", atMs: 10, label: "Save", author: "agent:Claude", expected: "Item saves.", actual: "500 error." },
    ];
    expect(introOf(m, marks)).toMatchObject({ expected: "Item saves.", actual: "500 error." });
    expect(introOf(m)!.expected).toBeUndefined();
  });

  it("introSentence strips long and short kind prefixes", () => {
    expect(introSentence("Bug report: Save fails.")).toBe("Save fails.");
    expect(introSentence("Bug: Save fails.")).toBe("Save fails.");
    expect(introSentence("feature: Bulk edit")).toBe("Bulk edit");
    expect(introSentence("Demo: Tour")).toBe("Tour");
    expect(introSentence("Bugfix: keep")).toBe("Bugfix: keep");
  });

  it("old file (no kind, no intro): no intro", () => {
    expect(introOf(makeRecording([]).manifest)).toBeUndefined();
  });
});

describe("IntroCard", () => {
  const intro = introOf(withManifest({ kind: "bug", intro: { text: "Bug report: Save shows a 500 error.", durMs: 3000 } }).manifest)!;
  const state = (phase: IntroState["phase"], dismiss = () => {}): IntroState => ({ intro, phase, dismiss });

  it("shows only the sentence: no kind chip, no title line, no author", () => {
    render(<IntroCard state={state("show")} />);
    const card = screen.getByTestId("intro-card");
    expect(card.dataset.phase).toBe("show");
    expect(card.textContent).toBe("Save shows a 500 error.");
    expect(card.querySelector("[data-slot=intro-kind]")).toBeNull();
    expect(card.querySelector("[data-slot=intro-agent]")).toBeNull();
    expect(card.textContent).not.toContain("Recorded by");
    expect(card.querySelector("[data-slot=intro-story]")).toBeNull();
    // The kind word stays for screen readers.
    expect(card.getAttribute("aria-label")).toBe("Bug report: Save shows a 500 error. Press Enter to hide intro.");
  });

  it("shows the expected and actual pair, actual in destructive ink", () => {
    render(<IntroCard state={{ intro: { ...intro, expected: "Item saves.", actual: "500 error." }, phase: "show", dismiss: () => {} }} />);
    const story = screen.getByTestId("intro-card").querySelector("[data-slot=intro-story]")!;
    expect(story.textContent).toBe("ExpectedItem saves.Actual500 error.");
    expect(screen.getByText("500 error.").className).toContain("text-destructive");
  });

  it("leave phase fades (no pointer), no phase renders nothing", () => {
    const { rerender } = render(<IntroCard state={state("leave")} />);
    expect(screen.getByTestId("intro-card").className).toContain("opacity-0");
    rerender(<IntroCard state={state(undefined)} />);
    expect(screen.queryByTestId("intro-card")).toBeNull();
  });

  it("click calls dismiss", () => {
    const dismiss = vi.fn();
    render(<IntroCard state={state("show", dismiss)} />);
    fireEvent.click(screen.getByTestId("intro-card"));
    expect(dismiss).toHaveBeenCalledOnce();
  });
});

describe("useIntro", () => {
  const m = withManifest({ kind: "bug", intro: { text: "Bug report: Save fails.", durMs: 3000 } }).manifest;
  const hook = (t: number) => renderHook(({ t }) => useIntro(m, t), { initialProps: { t } });

  it("show before durMs, leave until durMs + fade, then nothing", () => {
    const { result, rerender } = hook(0);
    expect(result.current.phase).toBe("show");
    rerender({ t: 2999 });
    expect(result.current.phase).toBe("show");
    rerender({ t: 3000 });
    expect(result.current.phase).toBe("leave");
    rerender({ t: 3000 + INTRO_FADE_MS - 1 });
    expect(result.current.phase).toBe("leave");
    rerender({ t: 3000 + INTRO_FADE_MS });
    expect(result.current.phase).toBeUndefined();
  });

  it("dismiss hides it; seek back shows it again", () => {
    const { result, rerender } = hook(1500);
    act(() => result.current.dismiss());
    expect(result.current.phase).toBeUndefined();
    rerender({ t: 1400 }); // small jitter back: still hidden
    expect(result.current.phase).toBeUndefined();
    rerender({ t: 500 });
    expect(result.current.phase).toBe("show");
  });

  it("dismiss very early (t < 250) still shows again on seek back to 0", () => {
    const { result, rerender } = hook(100);
    act(() => result.current.dismiss());
    rerender({ t: 180 });
    expect(result.current.phase).toBeUndefined();
    rerender({ t: 0 });
    expect(result.current.phase).toBe("show");
  });
});

describe("player: intro, actions, captions together", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(VTT)),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("intro hides subtitles; after it the chip and the subtitle share the stack", async () => {
    const ex = withManifest({ kind: "bug", intro: { text: "Bug report: Save shows a 500 error.", durMs: 2000 } });
    render(<LookHerePlayer recording={ex} media={{ captions: "c.vtt" }} />);
    expect(screen.getByTestId("intro-card")).toBeTruthy();
    // The cue exists at t=0, but the intro card is the caption.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("captions")).toBeNull();

    fireEvent.keyDown(window, { key: "l" }); // t = 5000
    fireEvent.keyDown(window, { key: "." }); // nudge, still before the click
    expect(screen.queryByTestId("intro-card")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("captions").textContent).toBe("Saving the item now"));
    const stack = screen.getByTestId("caption-stack");
    expect(stack.contains(screen.getByTestId("captions"))).toBe(true);
    expect(screen.getByTestId("video-stage").contains(stack)).toBe(true);
  });

  it("intro card is a button: Enter hides it, Space still plays", () => {
    render(<LookHerePlayer recording={withManifest({ kind: "demo" })} media={{}} />);
    const card = screen.getByRole("button", { name: /hide intro/i });
    expect(card.tabIndex).toBe(0);
    card.focus();
    fireEvent.keyDown(card, { key: " " });
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    fireEvent.keyDown(card, { key: "Enter" });
    expect(screen.queryByTestId("intro-card")).toBeNull();
  });

  it("action chips hide while the intro card shows", () => {
    render(<LookHerePlayer recording={withManifest({ kind: "bug" })} media={{}} />);
    expect(screen.getByTestId("intro-card")).toBeTruthy();
    expect(screen.queryByTestId("address-pill")).toBeNull();
    fireEvent.click(screen.getByTestId("intro-card"));
    expect(screen.getByTestId("address-text").textContent).toBe("http://x.test/items");
  });

  it("clicking the intro card hides it", () => {
    render(<LookHerePlayer recording={withManifest({ kind: "demo" })} media={{}} />);
    fireEvent.click(screen.getByTestId("intro-card"));
    expect(screen.queryByTestId("intro-card")).toBeNull();
  });

  it('"Show actions and cursor" and the a key hide and show the chip; default on', () => {
    render(<LookHerePlayer recording={makeRecording(EVENTS)} media={{}} />);
    // t=0: the first load, a typed URL: the address pill.
    expect(screen.getByTestId("address-text").textContent).toBe("http://x.test/items");
    const openSettings = () => fireEvent.keyDown(screen.getByRole("button", { name: "Playback settings" }), { key: "Enter" });
    openSettings();
    const item = screen.getByRole("menuitemcheckbox", { name: "Show actions and cursor" });
    expect(item.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(item);
    expect(screen.queryByTestId("address-pill")).toBeNull();
    openSettings();
    expect(screen.getByRole("menuitemcheckbox", { name: "Show actions and cursor" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.getByTestId("address-pill")).toBeTruthy();
    fireEvent.keyDown(window, { key: "A" });
    expect(screen.queryByTestId("address-pill")).toBeNull();
  });

  it('no "Show actions and cursor" item and no intro for an old file with no actions', () => {
    render(<LookHerePlayer recording={makeRecording([])} media={{}} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Playback settings" }), { key: "Enter" });
    expect(screen.queryByRole("menuitemcheckbox", { name: "Show actions and cursor" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    expect(screen.queryByTestId("intro-card")).toBeNull();
    const e = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("actions shortcut", () => {
  it("a calls actions when set; ignored when not", () => {
    const base: ShortcutContext = { t: 0, duration: 1000, marks: [], seek() {}, toggle() {}, pause() {}, setTab() {} };
    const actions = vi.fn();
    const key = () => {
      const e = new KeyboardEvent("keydown", { key: "a", cancelable: true });
      Object.defineProperty(e, "target", { value: document.body });
      return e;
    };
    expect(handleShortcut(key(), { ...base, actions })).toBe(true);
    expect(actions).toHaveBeenCalledOnce();
    expect(handleShortcut(key(), base)).toBe(false);
  });
});

describe("Video slots", () => {
  it("badge has its own slot, outside the zoom box and outside the caption stack", () => {
    const view = { stageRef: { current: null }, zoom: 1, setZoom() {}, cycleZoom() {}, fullscreen: false, toggleFullscreen() {} };
    render(
      <TooltipProvider>
        <Video
          videoRef={{ current: null }}
          src="x.mp4"
          width={1920}
          height={1080}
          t={0}
          annotations={[]}
          onToggle={() => {}}
          onError={() => {}}
          view={view}
          badge={<span data-testid="b">2x</span>}
          captions={<CaptionStack />}
        />
      </TooltipProvider>,
    );
    const b = screen.getByTestId("b");
    expect(screen.getByTestId("video-stage").contains(b)).toBe(true);
    expect(screen.getByTestId("video-zoom").contains(b)).toBe(false);
    expect(screen.getByTestId("caption-stack").contains(b)).toBe(false);
  });
});
