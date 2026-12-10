import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { usePlayhead } from "../src/player/usePlayhead";

describe("usePlayhead", () => {
  it("playhead: seek(4000) sets video.currentTime 4", () => {
    const video = document.createElement("video");
    let current = 0;
    Object.defineProperty(video, "currentTime", {
      get: () => current,
      set: (v: number) => {
        current = v;
      },
    });
    const ref = { current: video };
    const { result } = renderHook(() => usePlayhead(ref, 10000));
    act(() => result.current.seek(4000));
    expect(video.currentTime).toBe(4);
    expect(result.current.t).toBe(4000);
  });

  it("works with no video: seek moves the clock and clamps to the duration", () => {
    const ref = { current: null };
    const { result } = renderHook(() => usePlayhead(ref, 3000));
    act(() => result.current.seek(5000));
    expect(result.current.t).toBe(3000);
    act(() => result.current.seek(-10));
    expect(result.current.t).toBe(0);
  });
});
