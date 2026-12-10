import { describe, expect, it } from "vitest";
import type { Comment, RecordingEvent, Mark } from "@lookhere/format/browser";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { activeMarkId, commentsInWindow, STEP_LEAD_MS, stepEvidence, stepEvidenceAll, lastExpectation, rateLabel, stepLabel, stepRates, stepWindows, windowOf } from "../src/player/steps";
import { net } from "./fixtures";

const mark = (id: string, atMs: number): Mark => ({ id, atMs, label: id, author: "Claude" });
const comment = (id: string, atMs?: number): Comment => ({
  id,
  atMs,
  body: id,
  author: "Jan",
  createdAt: "2026-12-04T00:00:00.000Z",
});

describe("stepWindows", () => {
  it("sorts marks; each window starts STEP_LEAD_MS before its mark and ends where the next starts; the last is open-ended", () => {
    expect(STEP_LEAD_MS).toBe(300);
    const w = stepWindows([mark("b", 3000), mark("a", 1000), mark("c", 7000)]);
    expect(w.map((x) => [x.mark.id, x.index, x.fromMs, x.toMs])).toEqual([
      ["a", 0, 700, 2700],
      ["b", 1, 2700, 6700],
      ["c", 2, 6700, Infinity],
    ]);
  });

  it("the lead is capped at half the gap to the previous mark, and at 0", () => {
    const w = stepWindows([mark("a", 100), mark("b", 400), mark("c", 5000)]);
    expect(w.map((x) => [x.fromMs, x.toMs])).toEqual([
      [0, 250],
      [250, 4700],
      [4700, Infinity],
    ]);
  });

  it("two marks at the same time: the later one holds the time from the mark on", () => {
    const w = stepWindows([mark("a", 2000), mark("b", 2000), mark("c", 5000)]);
    expect(w.map((x) => [x.fromMs, x.toMs])).toEqual([
      [1700, 2000],
      [2000, 4700],
      [4700, Infinity],
    ]);
    expect(windowOf(w, 2000)).toBe(1);
    const ev = stepEvidenceAll(w, [{ t: 2000, type: "error", text: "x" }], "http://x.test/");
    expect(ev.map((e) => e.errors)).toEqual([0, 1, 0]);
  });

  it("no marks: empty", () => {
    expect(stepWindows([])).toEqual([]);
  });
});

describe("stepEvidence", () => {
  const env = "http://x.test/";
  const events: RecordingEvent[] = [
    { t: 999, type: "error", text: "before" },
    { t: 1000, type: "error", text: "boom" },
    { t: 1100, type: "console", level: "error", text: "bad" },
    { t: 1200, type: "console", level: "warn", text: "meh" },
    net(1300, { status: 500 }),
    net(1400, { url: "http://tracker.other/p", status: 404 }),
    net(1500),
    { t: 1600, type: "console", level: "error", text: "Failed to load resource: 500", source: { url: "http://x.test/api/item/1300", line: 0 } },
    { t: 1700, type: "action", kind: "click", selector: "#a" },
    { t: 1800, type: "navigation", url: "http://x.test/b", kind: "spa" },
    { t: 2000, type: "action", kind: "click", selector: "#after" },
  ];

  it("counts events with fromMs <= t < toMs", () => {
    expect(stepEvidence({ fromMs: 1000, toMs: 2000 }, events, env)).toEqual({
      errors: 2,
      failedRequests: 1,
      actions: 2,
      requests: 2, // the third-party request does not count
    });
  });

  it("an empty window: all zero", () => {
    expect(stepEvidence({ fromMs: 5000, toMs: 6000 }, events, env)).toEqual({
      errors: 0,
      failedRequests: 0,
      actions: 0,
      requests: 0,
    });
  });
});

describe("windowOf", () => {
  const w = stepWindows([mark("a", 1000), mark("b", 3000), mark("c", 7000)]);
  it("finds the last window with fromMs <= t; -1 before the first", () => {
    expect([500, 700, 2699, 2700, 6699, 6700, 50_000].map((t) => windowOf(w, t))).toEqual([-1, 0, 0, 1, 1, 2, 2]);
    expect(windowOf([], 100)).toBe(-1);
  });
});

describe("stepEvidenceAll", () => {
  it("matches stepEvidence per window; events before step 1 count nowhere; late events land in the last step", () => {
    const w = stepWindows([mark("a", 1000), mark("b", 3000)]);
    const events: RecordingEvent[] = [
      { t: 500, type: "error", text: "before" },
      { t: 1000, type: "console", level: "error", text: "a" },
      net(1500, { status: 500 }),
      { t: 3000, type: "action", kind: "click", selector: "#b" },
      { t: 9000, type: "error", text: "after the end" },
      net(9500),
    ];
    const all = stepEvidenceAll(w, events, "http://x.test/");
    expect(all).toEqual(w.map((x) => stepEvidence(x, events, "http://x.test/")));
    expect(all).toEqual([
      { errors: 1, failedRequests: 1, actions: 0, requests: 1 },
      { errors: 1, failedRequests: 0, actions: 1, requests: 1 },
    ]);
  });

  it("no windows: empty", () => {
    expect(stepEvidenceAll([], [{ t: 1, type: "error", text: "x" }], "http://x.test/")).toEqual([]);
  });
});

describe("commentsInWindow", () => {
  it("keeps timed comments in the window, sorted; drops untimed", () => {
    const cs = [comment("late", 1900), comment("none"), comment("early", 1000), comment("out", 2000)];
    expect(commentsInWindow(cs, { fromMs: 1000, toMs: 2000 }).map((c) => c.id)).toEqual(["early", "late"]);
  });
});

describe("sample recording (packages/cli/test/sample)", () => {
  const dir = resolve(__dirname, "../../cli/test/sample") + "/";
  const marks = JSON.parse(readFileSync(dir + "marks.json", "utf8")) as Mark[];
  const events = readFileSync(dir + "events.jsonl", "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as RecordingEvent);

  it("step 3 holds the Crash click and the crash error (they come a few ms before its mark)", () => {
    const w = stepWindows(marks);
    const step3 = w[2]!;
    const inStep = events.filter((e) => e.t >= step3.fromMs && e.t < step3.toMs);
    expect(inStep.some((e) => e.type === "action" && e.selector === "#crash")).toBe(true);
    expect(inStep.some((e) => e.type === "error" && e.text.includes("fixture crash"))).toBe(true);
    const ev = stepEvidenceAll(w, events, "http://127.0.0.1:4173/");
    expect(ev[2]!.actions).toBe(1);
    expect(ev[2]!.errors).toBeGreaterThan(0);
    // The active step and the seek target stay on the mark.
    expect(activeMarkId(marks, step3.fromMs + 1)).toBe("m2");
    expect(activeMarkId(marks, step3.mark.atMs)).toBe("m3");
  });
});

describe("stepLabel", () => {
  it('drops "N. ", "N) ", "N: ", "N - " and "Step N:"', () => {
    expect(stepLabel("1. Load data")).toBe("Load data");
    expect(stepLabel("2) Fill login")).toBe("Fill login");
    expect(stepLabel("Step 3: Crash")).toBe("Crash");
    expect(stepLabel("step 4 - Save")).toBe("Save");
  });

  it("drops a prefix with another number too (the rail shows its own number)", () => {
    expect(stepLabel("3. Not this number")).toBe("Not this number");
  });

  it("keeps numbers that are content and labels that would be empty", () => {
    expect(stepLabel("1.5 s delay")).toBe("1.5 s delay");
    expect(stepLabel("404: Not found")).toBe("404: Not found");
    expect(stepLabel("500 - Save fails")).toBe("500 - Save fails");
    expect(stepLabel("3: Crash")).toBe("3: Crash");
    expect(stepLabel("10 rows")).toBe("10 rows");
    expect(stepLabel("1.")).toBe("1.");
    expect(stepLabel("Load data")).toBe("Load data");
  });
});

describe("stepRates", () => {
  const ws = stepWindows([mark("a", 0), mark("b", 1000), mark("c", 5000)]);
  it("gives the highest rate of a span that overlaps the step, from its mark to the next mark", () => {
    const spans = [
      { fromMs: 1200, toMs: 3000, rate: 4 },
      { fromMs: 3000, toMs: 4000, rate: 2 },
      { fromMs: 9000, toMs: 9500, rate: 1.5 },
    ];
    expect(stepRates(ws, spans)).toEqual([undefined, 4, 1.5]);
  });

  it("ignores rate 1 and spans that only touch the step edge", () => {
    expect(stepRates(ws, [{ fromMs: 500, toMs: 1000, rate: 1 }, { fromMs: 800, toMs: 1000, rate: 3 }])).toEqual([3, undefined, undefined]);
  });

  it("formats the hint", () => {
    expect(rateLabel(4)).toBe("4x");
    expect(rateLabel(1.5)).toBe("1.5x");
  });
});

describe("lastExpectation", () => {
  it("takes the last mark in time order with expected or actual", () => {
    const ms: Mark[] = [
      { ...mark("late", 9000), actual: "500 error" },
      { ...mark("early", 1000), expected: "Saved", actual: "Nothing" },
      mark("none", 12_000),
    ];
    expect(lastExpectation(ms)).toEqual({ expected: undefined, actual: "500 error" });
    expect(lastExpectation([mark("x", 0)])).toBeUndefined();
  });
});
