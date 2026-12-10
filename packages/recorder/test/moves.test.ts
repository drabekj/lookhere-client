import type { RecordingEvent } from "@lookhere/format";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOVE_MIN_PX, MoveFilter, scaleAction } from "../src/capture/actions.js";

type ActionEvent = Extract<RecordingEvent, { type: "action" }>;

const move = (t: number, x: number, y: number): ActionEvent => ({ t, type: "action", kind: "move", selector: "", x, y });
const click = (t: number, x: number, y: number): ActionEvent => ({ t, type: "action", kind: "click", selector: "#b", x, y });

describe("MoveFilter (distance in video px, after scaling)", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps moves >= 12 px apart; a short step waits and is kept when the pointer stops", () => {
    vi.useFakeTimers();
    const out: ActionEvent[] = [];
    const f = new MoveFilter((e) => out.push(e));
    f.push(move(0, 100, 100)); // first point: kept
    f.push(move(100, 105, 100)); // 5 px: held
    f.push(move(200, 100 + MOVE_MIN_PX, 100)); // 12 px from the last kept: kept, held one dropped
    f.push(move(300, 115, 103)); // 4.2 px: held (end of the burst)
    expect(out.map((e) => e.x)).toEqual([100, 112]);
    vi.advanceTimersByTime(300);
    expect(out.map((e) => [e.t, e.x, e.y])).toEqual([
      [0, 100, 100],
      [200, 112, 100],
      [300, 115, 103],
    ]);
  });

  it("slow drift: held steps add up and pass 12 px", () => {
    vi.useFakeTimers();
    const out: ActionEvent[] = [];
    const f = new MoveFilter((e) => out.push(e));
    for (let i = 0; i <= 6; i++) f.push(move(i * 100, 100 + i * 3, 100));
    // 0, 12 (i=4) kept; 15, 18 held, the last one comes at the end.
    expect(out.map((e) => e.x)).toEqual([100, 112]);
    f.flush();
    expect(out.map((e) => e.x)).toEqual([100, 112, 118]);
  });

  it("a click resets the point and drops a held move; scroll and input pass through", () => {
    vi.useFakeTimers();
    const out: ActionEvent[] = [];
    const f = new MoveFilter((e) => out.push(e));
    f.push(move(0, 100, 100));
    f.push(move(100, 104, 100)); // held
    f.push(click(110, 104, 100));
    f.push(move(120, 106, 100)); // 2 px from the click: held
    f.push({ t: 130, type: "action", kind: "scroll", selector: "window", x: 0, y: 5000 });
    f.push({ t: 140, type: "action", kind: "input", selector: "#e", value: "a" });
    f.flush();
    expect(out.map((e) => [e.kind, e.x])).toEqual([
      ["move", 100],
      ["click", 104],
      ["scroll", 0],
      ["input", undefined],
      ["move", 106],
    ]);
  });

  it("a held move at the same point as the last one is not repeated", () => {
    const out: ActionEvent[] = [];
    const f = new MoveFilter((e) => out.push(e));
    f.push(click(0, 50, 50));
    f.push(move(10, 50, 50));
    f.flush();
    expect(out.map((e) => e.kind)).toEqual(["click"]);
  });
});

describe("scaleAction", () => {
  const frame = { size: { width: 1000, height: 500 }, scale: { x: 0.5, y: 0.5 } };

  it("scales x/y and rect to video px and clips them to the frame", () => {
    const e: ActionEvent = {
      t: 0,
      type: "action",
      kind: "click",
      selector: "#b",
      x: 2100,
      y: 30,
      rect: { x: 1900, y: 20, w: 400, h: 40.4 },
    };
    scaleAction(e, frame);
    expect(e).toMatchObject({ x: 999, y: 15, rect: { x: 950, y: 10, w: 50, h: 20 } });
  });

  it("input without x/y: rect only, x/y stay unset", () => {
    const e: ActionEvent = { t: 0, type: "action", kind: "input", selector: "#e", rect: { x: 10, y: 10, w: 200, h: 30 } };
    scaleAction(e, frame);
    expect(e).toEqual({ t: 0, type: "action", kind: "input", selector: "#e", rect: { x: 5, y: 5, w: 100, h: 15 } });
  });

  it("scroll offsets are scaled, not clipped", () => {
    const e: ActionEvent = { t: 0, type: "action", kind: "scroll", selector: "window", x: 0, y: 4000 };
    scaleAction(e, frame);
    expect(e.y).toBe(2000);
  });

  it("no frame yet: nothing changes", () => {
    const e = move(0, 3000, 3000);
    scaleAction(e, undefined);
    expect(e.x).toBe(3000);
  });
});
