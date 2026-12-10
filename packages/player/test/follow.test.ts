import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useFollow } from "../src/panels/useFollow";

const events = [{ t: 0 }, { t: 1000 }, { t: 2000 }];

describe("useFollow", () => {
  it("follow: events at [0,1000,2000], t=1500 -> index 1", () => {
    const { result } = renderHook(() => useFollow(events, 1500));
    expect(result.current).toBe(1);
  });

  it("is -1 before the first event and the last index after the end", () => {
    expect(renderHook(() => useFollow(events, -1)).result.current).toBe(-1);
    expect(renderHook(() => useFollow(events, 2000)).result.current).toBe(2);
    expect(renderHook(() => useFollow(events, 9000)).result.current).toBe(2);
    expect(renderHook(() => useFollow([], 9000)).result.current).toBe(-1);
  });
});
