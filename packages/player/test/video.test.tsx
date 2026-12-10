import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { Video, type VideoView } from "../src/player/Video";
import { net } from "./fixtures";
import { TooltipProvider } from "../src/ui/tooltip";
import { handleShortcut, type ShortcutContext } from "../src/player/shortcuts";
import { clampPan, nextZoom, panBy, zoomTransform } from "../src/player/zoom";
import { makeRecording } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

function key(k: string): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  Object.defineProperty(e, "target", { value: document.body });
  return e;
}

describe("video zoom math", () => {
  it("nextZoom cycles fit -> 1.5x -> 2x -> fit", () => {
    expect(nextZoom(1)).toBe(1.5);
    expect(nextZoom(1.5)).toBe(2);
    expect(nextZoom(2)).toBe(1);
  });

  it("pan is clamped so the video edge never leaves the frame", () => {
    expect(clampPan({ x: 80, y: -80 }, 2)).toEqual({ x: 50, y: -50 });
    expect(clampPan({ x: 30, y: 10 }, 1)).toEqual({ x: 0, y: 0 });
    expect(clampPan({ x: 30, y: 10 }, 1.5)).toEqual({ x: 25, y: 10 });
  });

  it("panBy moves by drag px as a percent of the frame, clamped", () => {
    expect(panBy({ x: 0, y: 0 }, 100, -50, 1000, 500, 2)).toEqual({ x: 10, y: -10 });
    expect(panBy({ x: 0, y: 0 }, 5000, 0, 1000, 500, 2)).toEqual({ x: 50, y: 0 });
    expect(panBy({ x: 0, y: 0 }, 100, 0, 0, 0, 2)).toEqual({ x: 0, y: 0 });
  });

  it("zoomTransform is a translate then scale (video and overlay share it)", () => {
    expect(zoomTransform(1, { x: 0, y: 0 })).toBe("none");
    expect(zoomTransform(2, { x: 10, y: -5 })).toBe("translate(10%, -5%) scale(2)");
  });
});

describe("video shortcuts", () => {
  it("f toggles fullscreen, z cycles the zoom", () => {
    const c: ShortcutContext = {
      t: 0,
      duration: 1000,
      marks: [],
      seek: vi.fn(),
      toggle: vi.fn(),
      pause: vi.fn(),
      setTab: vi.fn(),
      fullscreen: vi.fn(),
      zoom: vi.fn(),
    };
    expect(handleShortcut(key("f"), c)).toBe(true);
    expect(c.fullscreen).toHaveBeenCalledOnce();
    expect(handleShortcut(key("Z"), c)).toBe(true);
    expect(c.zoom).toHaveBeenCalledOnce();
  });
});

describe("video controls", () => {
  it("zoom buttons scale the video and overlay together; fullscreen button and F call requestFullscreen on the stage", () => {
    const request = vi.fn(() => Promise.resolve());
    HTMLElement.prototype.requestFullscreen = request;
    render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4" }} />);
    const zoomed = screen.getByTestId("video-zoom");
    expect(zoomed.querySelector("video")).toBeTruthy();
    expect(zoomed.querySelector("svg")).toBeTruthy();
    expect(zoomed.style.transform).toBe("none");

    fireEvent.click(screen.getByRole("radio", { name: "Zoom 2x" }));
    expect(zoomed.style.transform).toBe("translate(0%, 0%) scale(2)");
    fireEvent.click(screen.getByRole("radio", { name: "Fit" }));
    expect(zoomed.style.transform).toBe("none");
    fireEvent.keyDown(window, { key: "z" });
    expect(zoomed.style.transform).toBe("translate(0%, 0%) scale(1.5)");

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.contexts[0]).toBe(screen.getByTestId("video-stage"));
    fireEvent.keyDown(window, { key: "f" });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("video poster", () => {
  it("media.poster is the <video> poster (the first real frame, not the blank start)", () => {
    const { container, unmount } = render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4", poster: "p.jpg" }} />);
    expect(container.querySelector("video")?.getAttribute("poster")).toBe("p.jpg");
    unmount();
    const { container: c2 } = render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4" }} />);
    expect(c2.querySelector("video")?.hasAttribute("poster")).toBe(false);
  });
});

function stubView(zoom: number): VideoView {
  return {
    stageRef: { current: null },
    zoom,
    setZoom: vi.fn(),
    cycleZoom: vi.fn(),
    fullscreen: false,
    toggleFullscreen: vi.fn(),
  };
}

describe("video review follow-ups", () => {
  it("zoomed: a click toggles play; a drag does not; the next click after a drag toggles again", () => {
    const onToggle = vi.fn();
    render(
      <TooltipProvider>
      <Video
        videoRef={{ current: null }}
        src="x.mp4"
        width={1920}
        height={1080}
        t={0}
        annotations={[]}
        onToggle={onToggle}
        onError={() => {}}
        view={stubView(2)}
      />
      </TooltipProvider>,
    );
    const zoomed = screen.getByTestId("video-zoom");
    expect(zoomed.className).toContain("touch-none");
    // A plain click (pointer capture sends the click to the zoom box).
    fireEvent.pointerDown(zoomed, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(zoomed, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.click(zoomed);
    expect(onToggle).toHaveBeenCalledTimes(1);
    // A drag: its click is skipped.
    fireEvent.pointerDown(zoomed, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(zoomed, { clientX: 60, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(zoomed, { clientX: 60, clientY: 10, pointerId: 1 });
    fireEvent.click(zoomed);
    expect(onToggle).toHaveBeenCalledTimes(1);
    // The next real click works.
    fireEvent.pointerDown(zoomed, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(zoomed, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.click(zoomed);
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("a drag whose click never comes does not swallow the next click", () => {
    const onToggle = vi.fn();
    render(
      <TooltipProvider>
      <Video
        videoRef={{ current: null }}
        src="x.mp4"
        width={1920}
        height={1080}
        t={0}
        annotations={[]}
        onToggle={onToggle}
        onError={() => {}}
        view={stubView(2)}
      />
      </TooltipProvider>,
    );
    const zoomed = screen.getByTestId("video-zoom");
    fireEvent.pointerDown(zoomed, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(zoomed, { clientX: 60, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(zoomed, { clientX: 60, clientY: 10, pointerId: 1 });
    fireEvent.pointerDown(zoomed, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(zoomed, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.click(zoomed);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("fullscreenchange updates the button label to Exit fullscreen and back", () => {
    render(<LookHerePlayer recording={makeRecording([])} media={{ video: "x.mp4" }} />);
    const stage = screen.getByTestId("video-stage");
    let el: Element | null = stage;
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => el });
    act(() => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeTruthy();
    el = null;
    act(() => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    expect(screen.getByRole("button", { name: "Fullscreen" })).toBeTruthy();
    delete (document as { fullscreenElement?: unknown }).fullscreenElement;
  });

  it("timeline error ticks skip third-party failures, like the Network badge", () => {
    const ex = makeRecording([
      net(1000, { url: "http://x.test/api/save", status: 500 }),
      net(8000, { url: "https://www.googletagmanager.com/gtm.js", status: undefined, failed: "net::ERR_CONNECTION_REFUSED" }),
    ]);
    render(<LookHerePlayer recording={ex} media={{}} />);
    const ticks = screen.getAllByRole("button", { name: /^(Error|\d+ errors) at / });
    expect(ticks).toHaveLength(1);
    expect(ticks[0]!.getAttribute("aria-label")).toBe("Error at 0:01");
  });
});
