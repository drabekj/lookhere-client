import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { Annotation } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { Overlay } from "../src/player/Overlay";
import { authorInfo } from "../src/ui/author-chip";
import { DRIFT_MS, useNarration } from "../src/player/useNarration";
import { handleShortcut, type ShortcutContext } from "../src/player/shortcuts";
import { makeRecording } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

type Fake = { paused: boolean; currentTime: number; playbackRate: number; duration: number; ended: boolean };

/** A media element with settable fake props (jsdom has no media playback). */
function fakeMedia<T extends HTMLMediaElement>(el: T): T & Fake {
  const s: Fake = { paused: true, currentTime: 0, playbackRate: 1, duration: 10, ended: false };
  for (const k of Object.keys(s) as (keyof Fake)[]) {
    Object.defineProperty(el, k, {
      configurable: true,
      get: () => s[k],
      set: (v: never) => {
        s[k] = v;
      },
    });
  }
  el.play = vi.fn(() => {
    s.paused = false;
    el.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  el.pause = vi.fn(() => {
    s.paused = true;
    el.dispatchEvent(new Event("pause"));
  });
  return el as T & Fake;
}

describe("useNarration", () => {
  it("audio follows video play, pause, seek and rate within the drift limit", () => {
    const video = fakeMedia(document.createElement("video"));
    const audio = fakeMedia(document.createElement("audio"));
    renderHook(() => useNarration(video, audio));

    video.currentTime = 2;
    void video.play();
    expect(audio.play).toHaveBeenCalled();
    expect(audio.paused).toBe(false);
    expect(Math.abs(audio.currentTime - video.currentTime)).toBeLessThan(DRIFT_MS / 1000);

    // Seek while playing.
    video.currentTime = 7.5;
    video.dispatchEvent(new Event("seeked"));
    expect(Math.abs(audio.currentTime - 7.5)).toBeLessThan(0.3);

    // Rate change.
    video.playbackRate = 1.5;
    video.dispatchEvent(new Event("ratechange"));
    expect(audio.playbackRate).toBe(1.5);

    // Small drift is left alone; drift over 300 ms resyncs.
    audio.currentTime = 7.6;
    video.dispatchEvent(new Event("timeupdate"));
    expect(audio.currentTime).toBe(7.6);
    audio.currentTime = 9;
    video.dispatchEvent(new Event("timeupdate"));
    expect(audio.currentTime).toBe(7.5);

    // Pause.
    video.pause();
    expect(audio.pause).toHaveBeenCalled();
    expect(audio.paused).toBe(true);
  });

  it("starts in sync with a video that already plays, and does not restart an ended clip", () => {
    const video = fakeMedia(document.createElement("video"));
    const audio = fakeMedia(document.createElement("audio"));
    video.paused = false;
    video.currentTime = 3;
    renderHook(() => useNarration(video, audio));
    expect(audio.currentTime).toBe(3);
    expect(audio.play).toHaveBeenCalledOnce();

    audio.paused = true;
    audio.ended = true;
    audio.currentTime = 10;
    video.currentTime = 10.1;
    video.dispatchEvent(new Event("timeupdate"));
    expect(audio.play).toHaveBeenCalledOnce();
  });

  it("does nothing without both elements", () => {
    const video = fakeMedia(document.createElement("video"));
    renderHook(() => useNarration(video, null));
    expect(() => video.dispatchEvent(new Event("play"))).not.toThrow();
  });
});

const VTT = `WEBVTT

00:00:00.000 --> 00:00:02.000
First line

00:00:04.000 --> 00:00:07.000
Second line
`;

describe("player captions and narration controls", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(VTT)),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the cue at the play head; CC button and C hide and show it", async () => {
    // No video: the fallback clock runs, so `l` (+5 s) moves the play head.
    render(<LookHerePlayer recording={makeRecording([])} media={{ captions: "c.vtt" }} />);
    await waitFor(() => expect(screen.getByTestId("captions").textContent).toBe("First line"));
    const cc = screen.getByRole("button", { name: "Captions" });
    expect(cc.getAttribute("aria-pressed")).toBe("true");

    fireEvent.keyDown(window, { key: "l" });
    expect(screen.getByTestId("captions").textContent).toBe("Second line");

    fireEvent.click(cc);
    expect(cc.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("captions")).toBeNull();

    fireEvent.keyDown(window, { key: "c" });
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("captions").textContent).toBe("Second line");
    fireEvent.keyDown(window, { key: "C" });
    expect(screen.queryByTestId("captions")).toBeNull();
  });

  it("captions sit in the video frame, outside the zoom box, so zoom and fullscreen keep them", async () => {
    render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4", captions: "c.vtt" }} />);
    const line = await screen.findByTestId("captions");
    expect(screen.getByTestId("video-stage").contains(line)).toBe(true);
    expect(screen.getByTestId("video-zoom").contains(line)).toBe(false);
  });

  it("no CC and no narration buttons without captions or audio", () => {
    render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4" }} />);
    expect(screen.queryByRole("button", { name: "Captions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Narration" })).toBeNull();
    // C does nothing and is not swallowed.
    const e = new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it("narration button mutes and unmutes the audio element", () => {
    const { container } = render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4", audio: "a.m4a" }} />);
    const audio = container.querySelector("audio")!;
    expect(audio.getAttribute("src")).toBe("a.m4a");
    const btn = screen.getByRole("button", { name: "Narration" });
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(audio.muted).toBe(false);
    act(() => {
      fireEvent.click(btn);
    });
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(audio.muted).toBe(true);
  });
});

describe("captions shortcut", () => {
  it("c calls captions when set; ignored when not", () => {
    const c: ShortcutContext = {
      t: 0,
      duration: 1000,
      marks: [],
      seek: vi.fn(),
      toggle: vi.fn(),
      pause: vi.fn(),
      setTab: vi.fn(),
    };
    const key = () => {
      const e = new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true });
      Object.defineProperty(e, "target", { value: document.body });
      return e;
    };
    expect(handleShortcut(key(), c)).toBe(false);
    c.captions = vi.fn();
    expect(handleShortcut(key(), c)).toBe(true);
    expect(c.captions).toHaveBeenCalledOnce();
  });
});

describe("burned blur", () => {
  const blur: Annotation = {
    id: "a1",
    fromMs: 0,
    toMs: 5000,
    shape: "blur",
    rect: { x: 10, y: 10, w: 100, h: 40 },
    author: "Claude",
  };
  const box: Annotation = { ...blur, id: "a2", shape: "box" };

  it("Overlay draws no CSS blur when the blur is burned into the video", () => {
    const { container, rerender } = render(<Overlay annotations={[blur, box]} t={100} width={1920} height={1080} />);
    expect(container.querySelector('[data-shape="blur"]')).not.toBeNull();
    rerender(<Overlay annotations={[blur, box]} t={100} width={1920} height={1080} blurred />);
    expect(container.querySelector('[data-shape="blur"]')).toBeNull();
    expect(container.querySelector('[data-shape="box"]')).not.toBeNull();
  });

  it("media.blurred reaches the overlay", () => {
    const ex = makeRecording([]);
    ex.annotations = [blur];
    const { container } = render(<LookHerePlayer recording={ex} media={{ video: "x.mp4", blurred: true }} />);
    expect(container.querySelector('[data-shape="blur"]')).toBeNull();
  });
});

describe("agent labels", () => {
  it("text labels show their text, and each author gets a chip apart from the text", () => {
    const text: Annotation = {
      id: "a1",
      fromMs: 0,
      toMs: 5000,
      shape: "text",
      rect: { x: 10, y: 50, w: 300, h: 40 },
      text: "Toggle is off",
      author: "Claude",
    };
    const { container } = render(
      <Overlay
        annotations={[text, { ...text, id: "a2", author: "jan" }]}
        t={100}
        width={1920}
        height={1080}
        authorOf={(a) => authorInfo(a, { kind: "agent", name: "Claude" })}
      />,
    );
    expect(container.querySelector('[data-annotation="a1"]')?.textContent).toContain("Toggle is off");
    expect(container.querySelector('[data-annotation="a1"] [data-tag]')?.textContent).toBe("Toggle is off");
    const agent = container.querySelector('[data-annotation="a1"] [data-author-chip]')!;
    expect(agent.getAttribute("aria-label")).toBe("Agent: Claude");
    expect(agent.getAttribute("data-author-kind")).toBe("agent");
    const human = container.querySelector('[data-annotation="a2"] [data-author-chip]')!;
    expect(human.getAttribute("aria-label")).toBe("Human: jan");
    expect(human.textContent).toBe("J");
  });
});
