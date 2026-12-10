import { describe, expect, it } from "vitest";
import type { RecordingEvent } from "@lookhere/format/browser";
import {
  APPROACH_MAX_MS,
  ENTRY_SHARE,
  FADE_IN_MS,
  FADE_OUT_MS,
  FIELD_MS,
  FLASH_MS,
  HOVER_MAX_MS,
  LINGER_MS,
  PRESS_MS,
  PRESS_SCALE,
  RIPPLE_MS,
  cursorAt,
  cursorTrack,
  cursorWindows,
  highlightsAt,
  moveMs,
  newCursorPos,
} from "../src/player/cursorPath";

const FRAME = { width: 1920, height: 1080 };
const move = (t: number, x: number, y: number): RecordingEvent => ({ t, type: "action", kind: "move", selector: "", x, y });
const click = (t: number, x: number, y: number, rect?: { x: number; y: number; w: number; h: number }): RecordingEvent => ({
  t,
  type: "action",
  kind: "click",
  selector: "b",
  x,
  y,
  rect,
});
const key = (t: number, value: string): RecordingEvent => ({ t, type: "action", kind: "keypress", selector: "#a", value });
const scroll = (t: number): RecordingEvent => ({ t, type: "action", kind: "scroll", selector: "window", x: 0, y: 100 });

function at(events: RecordingEvent[], t: number, reduced = false) {
  const pos = newCursorPos();
  const shown = cursorAt(cursorTrack(events, FRAME), t, reduced, pos);
  return shown ? { ...pos } : null;
}
const windows = (events: RecordingEvent[]) => cursorWindows(cursorTrack(events, FRAME)).map((w) => [w.fromMs, w.toMs]);
/** The first time in [from, to] the cursor is visible. */
function firstShown(events: RecordingEvent[], from: number, to: number, reduced = false): number {
  for (let t = from; t <= to; t++) if (at(events, t, reduced)) return t;
  return NaN;
}

describe("moveMs (Fitts-like)", () => {
  it("is 400 ms when close, 1000 ms at most, longer for longer moves", () => {
    expect(moveMs(0)).toBe(400);
    expect(moveMs(100)).toBeGreaterThan(400);
    expect(moveMs(800)).toBeGreaterThan(moveMs(100));
    expect(moveMs(100_000)).toBe(1000);
  });
});

describe("cursor windows: click, hover, activate", () => {
  it("no pointer use: scroll, navigation, typing and passing moves get no cursor", () => {
    const events: RecordingEvent[] = [
      move(100, 10, 10),
      move(300, 300, 300),
      scroll(600),
      { t: 700, type: "navigation", kind: "load", url: "http://x.test/" },
      { t: 800, type: "action", kind: "input", selector: "#a", value: "x", x: 5, y: 5 },
    ];
    // 100 passes through (200 ms rest); 300 then rests: one hover window at 300.
    expect(windows(events)).toHaveLength(1);
    expect(windows([scroll(100), key(200, "a"), { t: 300, type: "navigation", kind: "spa", url: "http://x.test/b" }])).toEqual([]);
  });

  it("hover: a move with a rest >= 500 ms; it stays up to 3 s, then fades out over 250 ms", () => {
    const ev = [move(5000, 900, 500)];
    expect(at(ev, 5000)).toMatchObject({ x: 900, y: 500, opacity: 1 });
    expect(at(ev, 5000 + HOVER_MAX_MS - 1)).toMatchObject({ x: 900, y: 500, opacity: 1 });
    const fading = at(ev, 5000 + HOVER_MAX_MS + FADE_OUT_MS / 2)!;
    expect(fading.opacity).toBeGreaterThan(0);
    expect(fading.opacity).toBeLessThan(1);
    expect(at(ev, 5000 + HOVER_MAX_MS + FADE_OUT_MS)).toBeNull();
    expect(windows(ev)[0]![1]).toBe(5000 + HOVER_MAX_MS + FADE_OUT_MS);
  });

  it("hover: a rest under 500 ms is not a hover; small jitter (< 12 px) does not end the rest", () => {
    expect(windows([move(1000, 100, 100), move(1300, 800, 100), click(1400, 800, 100)])).toHaveLength(1);
    const jitter = [move(1000, 100, 100), move(1200, 105, 104), move(1400, 103, 98)];
    expect(windows(jitter)).toHaveLength(1);
    expect(windows(jitter)[0]![1]).toBe(1000 + HOVER_MAX_MS + FADE_OUT_MS);
  });

  it("hover: the rest ends at the next scroll or navigation", () => {
    expect(windows([move(1000, 100, 100), scroll(2000)])[0]![1]).toBe(2000 + FADE_OUT_MS);
    expect(at([move(1000, 100, 100), scroll(2000)], 2000 + FADE_OUT_MS)).toBeNull();
  });

  it("click: stays 1200 ms after the click, then fades out", () => {
    const ev = [click(5000, 400, 300)];
    expect(at(ev, 5000 + LINGER_MS - 1)).toMatchObject({ x: 400, y: 300, opacity: 1 });
    expect(at(ev, 5000 + LINGER_MS + FADE_OUT_MS)).toBeNull();
  });

  it("activate: Enter or Space right after the pointer got there opens a window; other keys or no pointer do not", () => {
    expect(windows([move(1000, 400, 400), key(1200, "Enter")])).toHaveLength(1);
    expect(at([move(1000, 400, 400), key(1200, " ")], 1200 + LINGER_MS - 1)).toMatchObject({ x: 400, y: 400 });
    expect(windows([key(1200, "Enter")])).toEqual([]);
    // A move that rests is a hover anyway; a plain key after a short pass is nothing.
    expect(windows([move(1000, 400, 400), move(1100, 900, 900), key(1150, "a"), move(1300, 100, 100)])).toHaveLength(1);
  });
});

describe("activate after a click", () => {
  it("Enter after a click does not send the cursor back to an old move spot", () => {
    const ev = [move(1000, 400, 400), click(1100, 800, 800), key(1300, "Enter")];
    // The move at 1000 is part of the click (no hover); the Enter has no move after the click: no activate.
    expect(windows(ev)).toHaveLength(1);
    for (const t of [1300, 1500, 2200]) expect(at(ev, t)).toMatchObject({ x: 800, y: 800 });
  });
});

describe("cursor travel", () => {
  it("never pops up at the target: first use enters from 35% of the frame toward the center", () => {
    const ev = [click(5000, 1500, 800)];
    const from = firstShown(ev, 5000 - APPROACH_MAX_MS, 5000);
    const p = at(ev, from)!;
    expect(p.x).toBeCloseTo(1500 - ENTRY_SHARE * 1920, 6);
    expect(p.y).toBeCloseTo(800 - ENTRY_SHARE * 1080, 6);
    expect(p.opacity).toBe(0);
    expect(at(ev, from + FADE_IN_MS)!.opacity).toBe(1);
    expect(at(ev, 5000)).toMatchObject({ x: 1500, y: 800 });
    // The window grows to fit the travel, up to 1200 ms before the target.
    expect(5000 - from).toBeGreaterThan(900);
    expect(5000 - from).toBeLessThanOrEqual(APPROACH_MAX_MS);
  });

  it("first entry toward the center from a left-top target, clamped inside the frame", () => {
    const ev = [click(5000, 100, 50)];
    const p = at(ev, firstShown(ev, 3000, 5000))!;
    expect(p.x).toBeCloseTo(100 + ENTRY_SHARE * 1920, 6);
    expect(p.y).toBeCloseTo(50 + ENTRY_SHARE * 1080, 6);
  });

  it("remembers its last spot across windows (any gap) and travels from there", () => {
    const ev = [move(1000, 1500, 800), click(60_000, 300, 200)];
    const from = firstShown(ev, 50_000, 60_000);
    expect(at(ev, from)).toMatchObject({ x: 1500, y: 800 });
    expect(at(ev, 60_000)).toMatchObject({ x: 300, y: 200 });
  });

  it("travel time grows with distance (400-1000 ms) and arrives at the target time", () => {
    const near = [move(1000, 500, 500), click(10_000, 560, 500)];
    const far = [move(1000, 1800, 1000), click(10_000, 100, 100)];
    const nearFrom = firstShown(near, 8000, 10_000);
    const farFrom = firstShown(far, 8000, 10_000);
    expect(10_000 - farFrom).toBeGreaterThan(10_000 - nearFrom);
    expect(at(near, 10_000)).toMatchObject({ x: 560, y: 500 });
    expect(at(far, 10_000)).toMatchObject({ x: 100, y: 100 });
  });

  it("recorded moves in the window are the path (it passes through them in order)", () => {
    const ev = [move(1000, 100, 100), move(9400, 900, 100), move(9600, 900, 600), click(10_000, 100, 600)];
    const hits: number[] = [];
    for (let t = 8800; t <= 10_000; t++) {
      const p = at(ev, t);
      if (!p) continue;
      if (Math.hypot(p.x - 900, p.y - 100) < 5) hits.push(1);
      if (Math.hypot(p.x - 900, p.y - 600) < 5) hits.push(2);
    }
    expect(hits).toContain(1);
    expect(hits).toContain(2);
    expect(hits.indexOf(2)).toBeGreaterThan(hits.lastIndexOf(1));
  });

  it("no recorded path: a slight arc; the side (left or right of the travel) alternates", () => {
    const ev = [move(1000, 1000, 300), click(10_000, 200, 300), click(20_000, 1000, 300)];
    const dirs = [-1, 1]; // travel 1 goes left, travel 2 goes right
    const offsets = [10_000, 20_000].map((tc, i) => {
      const from = firstShown(ev, tc - APPROACH_MAX_MS, tc);
      // Fade in, then travel: the middle of the travel is between fade end and the target.
      const travelFrom = from + FADE_IN_MS;
      const mid = at(ev, Math.round((travelFrom + tc) / 2))!;
      // Signed offset to the left of the travel direction.
      return (mid.y - 300) * dirs[i]!;
    });
    for (const o of offsets) {
      expect(Math.abs(o)).toBeGreaterThan(15);
      expect(Math.abs(o)).toBeLessThan(80);
    }
    expect(Math.sign(offsets[0]!)).toBe(-Math.sign(offsets[1]!));
  });

  it("ease-in-out: slow at the start and end, fast in the middle", () => {
    const ev = [move(1000, 1000, 300), click(10_000, 200, 300)];
    const from = firstShown(ev, 8000, 10_000) + FADE_IN_MS;
    const dur = 10_000 - from;
    const xAt = (f: number) => at(ev, Math.round(from + dur * f))!.x;
    const startStep = xAt(0) - xAt(0.1);
    const midStep = xAt(0.45) - xAt(0.55);
    const endStep = xAt(0.9) - xAt(1);
    expect(midStep).toBeGreaterThan(startStep);
    expect(midStep).toBeGreaterThan(endStep);
  });

  it("press: the arrow dips to 0.9 for 120 ms at a click; no dip on hover", () => {
    const ev = [click(5000, 400, 300)];
    expect(at(ev, 4990)!.scale).toBe(1);
    expect(at(ev, 5000)!.scale).toBe(PRESS_SCALE);
    expect(at(ev, 5000 + PRESS_MS - 1)!.scale).toBe(PRESS_SCALE);
    expect(at(ev, 5000 + PRESS_MS + 200)!.scale).toBe(1);
    expect(at([move(5000, 400, 300)], 5050)!.scale).toBe(1);
  });

  it("uses close together share one run: no fade between them", () => {
    const ev = [click(1000, 100, 100), click(2500, 500, 100)];
    for (let t = 1000; t <= 2500; t += 50) expect(at(ev, t)!.opacity).toBe(1);
    expect(at(ev, 1100)).toMatchObject({ x: 100, y: 100 });
    expect(at(ev, 2500)).toMatchObject({ x: 500, y: 100 });
    expect(windows(ev)).toHaveLength(1);
  });

  it("no jump at a merged boundary (t = previous click +-1 ms)", () => {
    const ev = [click(1000, 100, 100), click(2500, 500, 100)];
    for (const reduced of [false, true]) {
      const before = at(ev, 999, reduced)!;
      const after = at(ev, 1001, reduced)!;
      expect(before.x).toBeCloseTo(100, 0);
      expect(before.y).toBeCloseTo(100, 0);
      expect(after).toMatchObject({ x: 100, y: 100 });
    }
  });

  it("reduced motion: no travel, at the target for the window; in a run it holds the previous spot until the travel time", () => {
    const one = [click(5000, 200, 300)];
    const from = firstShown(one, 3000, 5000, true);
    expect(at(one, from, true)).toMatchObject({ x: 200, y: 300, scale: 1 });
    expect(at(one, 5000, true)).toMatchObject({ x: 200, y: 300, scale: 1 });
    const run = [click(1000, 100, 100), click(2500, 500, 100)];
    expect(at(run, 1050, true)).toMatchObject({ x: 100, y: 100 });
    expect(at(run, 2500, true)).toMatchObject({ x: 500, y: 100 });
  });

  it("binary search on many uses; the pos object is written in place", () => {
    const many: RecordingEvent[] = [];
    for (let i = 0; i < 20_000; i++) many.push(click(i * 3000 + 3000, i % 1000, 500));
    const track = cursorTrack(many, FRAME);
    const pos = newCursorPos();
    const start = performance.now();
    for (let k = 0; k < 20_000; k++) cursorAt(track, (k * 4877) % 60_000_000, false, pos);
    expect(performance.now() - start).toBeLessThan(200);
    expect(cursorAt(track, 3000 * 1234 + 3000, false, pos)).toBe(true);
    expect([pos.x, pos.y]).toEqual([234, 500]);
  });
});

describe("a real recording", () => {
  const PAT: RecordingEvent[] = [
    move(10_889, 1086, 494),
    scroll(24_420),
    move(25_468, 199, 393),
    click(25_479, 199, 393),
    scroll(25_600),
    scroll(26_600),
  ];

  it("travels in to the toggle around 10-11 s and rests there", () => {
    const from = firstShown(PAT, 9000, 10_889);
    expect(from).toBeGreaterThan(9600);
    expect(at(PAT, from)).not.toMatchObject({ x: 1086, y: 494 });
    expect(at(PAT, 10_889)).toMatchObject({ x: 1086, y: 494 });
    expect(at(PAT, 12_500)).toMatchObject({ x: 1086, y: 494, opacity: 1 });
    expect(at(PAT, 20_000)).toBeNull();
  });

  it("later travels from that spot to the field and clicks", () => {
    const from = firstShown(PAT, 20_000, 25_479);
    expect(25_479 - from).toBeLessThanOrEqual(APPROACH_MAX_MS);
    expect(at(PAT, from)).toMatchObject({ x: 1086, y: 494 });
    expect(at(PAT, 25_479)).toMatchObject({ x: 199, y: 393, scale: PRESS_SCALE });
    expect(windows(PAT)).toHaveLength(2);
  });
});

describe("highlightsAt", () => {
  const rect = { x: 10, y: 20, w: 100, h: 30 };

  it("click: ripple for 500 ms, element flash for 900 ms, both fade out", () => {
    const track = cursorTrack([click(1000, 40, 30, rect)], FRAME);
    expect(highlightsAt(track, 999, false)).toEqual([]);
    const h = highlightsAt(track, 1000, false);
    expect(h.map((x) => x.kind).sort()).toEqual(["flash", "ripple"]);
    expect(h.find((x) => x.kind === "ripple")).toMatchObject({ x: 40, y: 30, progress: 0 });
    expect(highlightsAt(track, 1000 + RIPPLE_MS / 2, false).find((x) => x.kind === "ripple")!.progress).toBeCloseTo(0.5, 6);
    expect(highlightsAt(track, 1000 + RIPPLE_MS, false).map((x) => x.kind)).toEqual(["flash"]);
    const flash = highlightsAt(track, 1000 + FLASH_MS - 100, false)[0]!;
    expect(flash).toMatchObject({ kind: "flash", rect });
    expect(flash.opacity).toBeLessThan(0.5);
    expect(highlightsAt(track, 1000 + FLASH_MS, false)).toEqual([]);
  });

  it("the flash ends at the first scroll after the click (real recording: click 25.48 s, sidebar scroll 25.6 s)", () => {
    const track = cursorTrack(
      [click(25_480, 40, 30, rect), { t: 25_600, type: "action", kind: "scroll", selector: "aside", x: 0, y: 200 }],
      FRAME,
    );
    expect(highlightsAt(track, 25_590, false).map((x) => x.kind).sort()).toEqual(["flash", "ripple"]);
    // The ripple is on the cursor tip, not on the content: it stays. The flash goes.
    expect(highlightsAt(track, 25_600, false).map((x) => x.kind)).toEqual(["ripple"]);
  });

  it("the flash ends at any navigation after the click, a spa change too", () => {
    for (const kind of ["load", "spa"] as const) {
      const track = cursorTrack([click(1000, 40, 30, rect), { t: 1300, type: "navigation", kind, url: "http://x.test/b" }], FRAME);
      expect(highlightsAt(track, 1299, false).some((x) => x.kind === "flash")).toBe(true);
      expect(highlightsAt(track, 1300, false).some((x) => x.kind === "flash")).toBe(false);
    }
  });

  it("click without a rect: ripple only", () => {
    const track = cursorTrack([click(1000, 40, 30)], FRAME);
    expect(highlightsAt(track, 1100, false).map((x) => x.kind)).toEqual(["ripple"]);
  });

  it("reduced motion: the ripple is a static ring (full size, no fade)", () => {
    const track = cursorTrack([click(1000, 40, 30, rect)], FRAME);
    expect(highlightsAt(track, 1000, true).find((x) => x.kind === "ripple")).toMatchObject({ progress: 1, opacity: 1 });
    expect(highlightsAt(track, 1400, true).find((x) => x.kind === "ripple")).toMatchObject({ progress: 1, opacity: 1 });
  });

  const input = (t: number, sel = "#name"): RecordingEvent => ({ t, type: "action", kind: "input", selector: sel, value: "x", rect });

  it("input: a steady field outline from t to t+1200, inputs into the same field join", () => {
    const track = cursorTrack([input(1000), input(1800), input(2500), input(6000, "#other")], FRAME);
    expect(track.fields).toHaveLength(2);
    expect(highlightsAt(track, 999, false)).toEqual([]);
    for (const t of [1000, 2000, 2500 + FIELD_MS - 1]) {
      const h = highlightsAt(track, t, false);
      expect(h).toHaveLength(1);
      expect(h[0]).toMatchObject({ kind: "field", rect, opacity: 1 });
    }
    expect(highlightsAt(track, 2500 + FIELD_MS, false)).toEqual([]);
    expect(highlightsAt(track, 6100, false)).toHaveLength(1);
  });

  it("the field outline ends at a scroll; typing after it starts a new outline", () => {
    const track = cursorTrack(
      [input(1000), { t: 1500, type: "action", kind: "scroll", selector: "window", x: 0, y: 100 }, input(1700)],
      FRAME,
    );
    expect(highlightsAt(track, 1499, false)).toHaveLength(1);
    expect(highlightsAt(track, 1600, false)).toEqual([]);
    expect(highlightsAt(track, 1700, false)).toHaveLength(1);
    expect(track.fields).toHaveLength(2);
  });

  it("input without a rect: no outline", () => {
    const track = cursorTrack([{ t: 1, type: "action", kind: "input", selector: "#a", value: "x", x: 1, y: 1 }], FRAME);
    expect(highlightsAt(track, 10, false)).toEqual([]);
  });

  it("reuses the result array and its items (no per-frame allocation)", () => {
    const track = cursorTrack([click(1000, 40, 30, rect)], FRAME);
    const a = highlightsAt(track, 1100, false);
    const first = a[0];
    const b = highlightsAt(track, 1200, false);
    expect(b).toBe(a);
    expect(b[0]).toBe(first);
    expect(highlightsAt(track, 5000, false)).toBe(a);
  });
});
