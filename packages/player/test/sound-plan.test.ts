import { describe, expect, it } from "vitest";
import type { RecordingEvent } from "@lookhere/format/browser";
import {
  DUCK, FLICK_GAP_MS, GAIN, KEY_RATE, MIN_TYPING_ROOM_MS, RATE_DOWN, RATE_UP, SUBMIT_GAP_MS, SUBMIT_RISE, TYPING_LEAD_MS, soundPlan,
} from "../src/player/soundPlan";
import type { Cue } from "../src/player/vtt";

type Extra = { fromX?: number; fromY?: number; durMs?: number; ticks?: number[] };
const action = (t: number, kind: string, over: Record<string, unknown> & Extra = {}) =>
  ({ t, type: "action", kind, selector: "#a", ...over }) as RecordingEvent;
const click = (t: number) => action(t, "click", { x: 10, y: 10 });
const scroll = (t: number, over: Extra & { x?: number; y?: number } = {}) => action(t, "scroll", { x: 0, y: 500, ...over });

describe("soundPlan", () => {
  it("keeps ticks and keys under the click", () => {
    for (const k of ["tick", "key", "submit"] as const) expect(GAIN[k]).toBeLessThan(GAIN.click);
  });

  it("plays a click at its t with full gain", () => {
    expect(soundPlan([click(1200)], [])).toEqual([{ t: 1200, kind: "click", rate: 1, gain: GAIN.click }]);
  });

  it("plays one tick per scroll tick offset at t + offset", () => {
    const plan = soundPlan([scroll(1000, { fromY: 0, y: 400, durMs: 300, ticks: [0, 100, 220, 300] })], []);
    expect(plan.map((s) => [s.t, s.kind])).toEqual([
      [1000, "tick"],
      [1100, "tick"],
      [1220, "tick"],
      [1300, "tick"],
    ]);
    for (const s of plan) expect(s.gain).toBe(GAIN.tick);
  });

  it("sets a lower pitch for up and a higher pitch for down, with at most 3% jitter", () => {
    const down = soundPlan([scroll(1000, { fromY: 0, y: 400, durMs: 200, ticks: [0, 100, 200] })], []);
    const up = soundPlan([scroll(5000, { fromY: 400, y: 0, durMs: 200, ticks: [0, 100, 200] })], []);
    for (const s of down) {
      expect(s.rate).toBeGreaterThanOrEqual(RATE_DOWN * 0.97 - 1e-9);
      expect(s.rate).toBeLessThanOrEqual(RATE_DOWN * 1.03 + 1e-9);
    }
    for (const s of up) {
      expect(s.rate).toBeGreaterThanOrEqual(RATE_UP * 0.97 - 1e-9);
      expect(s.rate).toBeLessThanOrEqual(RATE_UP * 1.03 + 1e-9);
    }
    // The jitter changes the pitch per tick.
    expect(new Set(down.map((s) => s.rate)).size).toBeGreaterThan(1);
  });

  it("gives the same jitter on every build", () => {
    const events = [scroll(1000, { fromY: 0, y: 400, durMs: 200, ticks: [0, 100, 200] }), scroll(9000)];
    expect(soundPlan(events, [])).toEqual(soundPlan(events, []));
  });

  it("plays a flick of 3 fading ticks for an old scroll without ticks", () => {
    const plan = soundPlan([scroll(2000)], []);
    expect(plan.map((s) => [s.t, s.kind, s.gain])).toEqual([
      [2000, "tick", GAIN.tick * 1],
      [2000 + FLICK_GAP_MS, "tick", GAIN.tick * 0.6],
      [2000 + 2 * FLICK_GAP_MS, "tick", GAIN.tick * 0.35],
    ]);
    expect(FLICK_GAP_MS).toBe(35);
  });

  it("plays a flick for an instant jump (one tick or durMs 0)", () => {
    expect(soundPlan([scroll(2000, { fromY: 0, y: 900, durMs: 0, ticks: [0] })], [])).toHaveLength(3);
    expect(soundPlan([scroll(2000, { fromY: 0, y: 900, durMs: 0, ticks: [0, 0] })], [])).toHaveLength(3);
  });

  it("plays a soft low key sound for a named key press", () => {
    expect(soundPlan([action(3000, "keypress", { value: "Enter" })], [])).toEqual([
      { t: 3000, kind: "key", rate: KEY_RATE, gain: GAIN.key },
    ]);
    expect(soundPlan([action(3000, "keypress", { value: "Control+s" })], [])).toHaveLength(1);
    expect(soundPlan([action(3000, "keypress", { value: "" })], [])).toEqual([]);
  });

  it("plays nothing for input, move, navigation and other events", () => {
    const events = [
      action(100, "input", { value: "abc" }),
      action(200, "move", { x: 1, y: 1 }),
      { t: 300, type: "navigation", url: "https://a.test/", kind: "load", cause: "link" } as RecordingEvent,
      { t: 400, type: "console", level: "log", text: "hi" } as RecordingEvent,
    ];
    expect(soundPlan(events, [])).toEqual([]);
  });

  it("ducks sounds inside a caption cue, the ends included", () => {
    const cues: Cue[] = [{ startMs: 1000, endMs: 2000, text: "Now I save" }];
    const plan = soundPlan([click(500), click(1000), click(1500), click(2000), click(2500)], cues);
    expect(plan.map((s) => s.gain)).toEqual([1, DUCK, DUCK, DUCK, 1].map((g) => g * GAIN.click));
  });

  it("sorts the sounds by t, also when the events come out of order", () => {
    const plan = soundPlan([click(5000), scroll(1000, { fromY: 0, y: 300, durMs: 300, ticks: [0, 150, 300] }), click(1200)], []);
    const ts = plan.map((s) => s.t);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
    expect(ts).toEqual([1000, 1150, 1200, 1300, 5000]);
  });
});

type Cause = "typed" | "link" | "back" | "forward" | "reload" | "form" | "script" | "other";
const nav = (t: number, over: { kind?: "load" | "spa"; cause?: Cause; startT?: number; url?: string } = {}) =>
  ({ t, type: "navigation", url: "https://a.test/", kind: "load", ...over }) as RecordingEvent;

describe("soundPlan: URL typed in the address bar", () => {
  const typed = (S: number, t = S + 400) => nav(t, { cause: "typed", startT: S });
  const keys = (plan: ReturnType<typeof soundPlan>) => plan.filter((s) => s.kind === "key");
  const submits = (plan: ReturnType<typeof soundPlan>) => plan.filter((s) => s.kind === "submit");

  it("plays the submit at startT exactly, then the higher second note", () => {
    const plan = soundPlan([typed(5000)], []);
    const sub = submits(plan);
    expect(sub.map((s) => s.t)).toEqual([5000, 5000 + SUBMIT_GAP_MS]);
    expect(sub[0]!.rate).toBe(1);
    expect(sub[1]!.rate).toBeCloseTo(SUBMIT_RISE, 6);
    expect(SUBMIT_RISE).toBeCloseTo(586 / 490, 2);
    expect(sub[1]!.gain).toBeLessThan(sub[0]!.gain);
    expect(SUBMIT_GAP_MS).toBe(70);
  });

  it("types 6-10 keys that end TYPING_LEAD_MS before the submit, with natural gaps", () => {
    for (const S of [4000, 5321, 9876, 12000, 33333]) {
      const k = keys(soundPlan([typed(S)], []));
      expect(k.length).toBeGreaterThanOrEqual(6);
      expect(k.length).toBeLessThanOrEqual(10);
      expect(k.at(-1)!.t).toBe(S - TYPING_LEAD_MS);
      const gaps = k.slice(1).map((s, i) => s.t - k[i]!.t);
      for (const g of gaps) {
        expect(g).toBeGreaterThanOrEqual(20);
        expect(g).toBeLessThanOrEqual(90);
      }
      // Not a machine: the gaps differ.
      expect(new Set(gaps).size).toBeGreaterThan(2);
    }
    expect(TYPING_LEAD_MS).toBe(120);
  });

  it("is the same on every build, with small pitch and level changes per key", () => {
    const a = soundPlan([typed(5000)], []);
    expect(a).toEqual(soundPlan([typed(5000)], []));
    const k = keys(a);
    expect(new Set(k.map((s) => s.rate)).size).toBeGreaterThan(1);
    for (const s of k) {
      expect(s.rate).toBeGreaterThan(0.9);
      expect(s.rate).toBeLessThan(1.1);
      expect(s.gain).toBeLessThanOrEqual(GAIN.key);
    }
  });

  it("uses t when an old recording has no startT", () => {
    const plan = soundPlan([nav(3000, { cause: "typed" })], []);
    expect(submits(plan)[0]!.t).toBe(3000);
    expect(keys(plan).at(-1)!.t).toBe(3000 - TYPING_LEAD_MS);
  });

  it("never types before 0 or before the previous action", () => {
    const k0 = keys(soundPlan([typed(400)], []));
    expect(k0.length).toBeGreaterThan(0);
    for (const s of k0) expect(s.t).toBeGreaterThanOrEqual(0);
    const k1 = keys(soundPlan([click(1000), typed(1000 + 360)], []));
    expect(k1.length).toBeGreaterThan(0);
    for (const s of k1) expect(s.t).toBeGreaterThan(1000);
    // A move is not an action that stops the typing.
    const k2 = keys(soundPlan([action(5000, "move", { x: 1, y: 1 }), typed(5100)], []));
    expect(k2.length).toBeGreaterThanOrEqual(6);
  });

  it("plays only the submit when there is less than MIN_TYPING_ROOM_MS of room", () => {
    expect(MIN_TYPING_ROOM_MS).toBe(300);
    const short = soundPlan([click(1000), typed(1000 + MIN_TYPING_ROOM_MS - 1)], []);
    expect(keys(short)).toEqual([]);
    expect(submits(short).map((s) => s.t)).toEqual([1299, 1299 + SUBMIT_GAP_MS]);
    expect(keys(soundPlan([typed(250)], []))).toEqual([]);
  });

  it("plays nothing for spa changes, links, reloads, back, forms, other, or a cause-less load", () => {
    const events = [
      nav(1000, { kind: "spa", startT: 900 }),
      nav(2000, { cause: "link", startT: 1900 }),
      nav(3000, { cause: "reload", startT: 2900 }),
      nav(4000, { cause: "back" }),
      nav(5000, { cause: "form" }),
      nav(6000, { cause: "other", startT: 5900 }),
      nav(7000),
      nav(8000, { kind: "spa", cause: "typed" }),
      nav(9000, { cause: "typed", url: "about:blank" }),
    ];
    expect(soundPlan(events, [])).toEqual([]);
  });

  it("ducks the typing and the submit under narration", () => {
    const cues: Cue[] = [{ startMs: 0, endMs: 10000, text: "Now I open the page" }];
    const loud = soundPlan([typed(5000)], []);
    const quiet = soundPlan([typed(5000)], cues);
    quiet.forEach((s, i) => expect(s.gain).toBeCloseTo(loud[i]!.gain * DUCK, 9));
  });
});
