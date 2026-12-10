import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { Recording } from "@lookhere/format/browser";
import { LookHerePlayer, type PanelView } from "../src/LookHerePlayer";

const recording: Recording = {
  manifest: {
    version: "1.0.0",
    id: "ex_test",
    title: "Test",
    createdAt: "2026-12-03T00:00:00.000Z",
    durationMs: 0,
    author: { kind: "agent", name: "Claude" },
    env: { url: "http://x.test/", browser: "Chrome", os: "darwin", viewport: { width: 1920, height: 1080 } },
    links: { jira: [] },
    sanitizer: { headers: 0, params: 0, bodyKeys: 0, inputs: 0 },
    files: { video: "video.mp4" },
  },
  // Action and navigation events: action captions, the story rail "Now" and the agent cursor must not add render cost.
  events: [
    ...Array.from({ length: 40 }, (_, i) => ({ t: i * 10, type: "action" as const, kind: "move" as const, selector: "", x: i * 20, y: i * 10 })),
    { t: 0, type: "navigation", kind: "load", url: "http://x.test/items", cause: "typed" },
    { t: 100, type: "action", kind: "click", selector: 'button:has-text("Save")', text: "Save", x: 1, y: 2, rect: { x: 0, y: 0, w: 80, h: 30 } },
    { t: 250, type: "action", kind: "input", selector: "#name", value: "Blue", rect: { x: 0, y: 40, w: 200, h: 30 } },
    { t: 400, type: "action", kind: "keypress", selector: "#name", value: "Enter" },
    { t: 3000, type: "info", text: "end" },
  ],
  marks: [{ id: "m1", atMs: 500, label: "One", author: "Claude" }],
  annotations: [],
  comments: [],
};

describe("render cost", () => {
  it("while playing, the panel slot gets t in 100 ms steps, not every frame", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    try {
      const panel = vi.fn((v: PanelView) => <div data-testid="panel">{v.t}</div>);
      render(<LookHerePlayer recording={recording} media={{}} panel={panel} />);
      expect(screen.getByText("No video was recorded")).toBeTruthy();
      act(() => screen.getByRole("button", { name: "Play" }).click());
      const before = panel.mock.calls.length;
      for (let i = 0; i < 30; i++) act(() => vi.advanceTimersByTime(16)); // ~480 ms, ~30 frames
      const calls = panel.mock.calls.length - before;
      expect(calls).toBeGreaterThan(0);
      expect(calls).toBeLessThanOrEqual(7);
      for (const [v] of panel.mock.calls.slice(before)) expect(v.t % 100).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
