import type { RecordingEvent } from "@lookhere/format";
import { createContext, runInContext } from "node:vm";
import type { CDPSession } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachActions, scaleAction } from "../src/capture/actions.js";
import { ACTIONS_LISTENER } from "../src/capture/actions-listener.js";
import { Clock } from "../src/capture/clock.js";
import { DEFAULT_RULES, Sanitizer } from "../src/sanitize.js";

type ActionEvent = Extract<RecordingEvent, { type: "action" }>;
type Posted = { kind: string; selector: string; ts: number; x?: number; y?: number; fromX?: number; fromY?: number; durMs?: number; ticks?: number[] };
type Handler = (e: unknown) => void;

/** A small fake element: only what the listener reads for scroll, click and keydown. */
function fakeEl(id: string, text = "") {
  return {
    nodeType: 1,
    tagName: "DIV",
    id,
    type: "",
    innerText: text,
    classList: [],
    parentElement: null,
    childElementCount: 0,
    firstChild: null,
    scrollLeft: 0,
    scrollTop: 0,
    getAttribute: () => null,
    closest: () => null,
    matches: () => false,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 50, height: 20 }),
  };
}

/**
 * Runs the listener source in a vm context with a fake page. Timers and Date come from this
 * realm, so vi fake timers control them.
 */
function page() {
  const docHandlers = new Map<string, Handler[]>();
  const winHandlers = new Map<string, Handler[]>();
  const add = (m: Map<string, Handler[]>) => (type: string, fn: Handler) => m.set(type, [...(m.get(type) ?? []), fn]);
  const posted: Posted[] = [];
  const document = { addEventListener: add(docHandlers), documentElement: {}, body: {} };
  const ctx = createContext({
    document,
    addEventListener: add(winHandlers),
    scrollX: 0,
    scrollY: 0,
    CSS: { escape: (s: string) => s },
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    setTimeout,
    clearTimeout,
    Date,
    __lookhereAction: (json: string) => posted.push(JSON.parse(json) as Posted),
  });
  runInContext(ACTIONS_LISTENER, ctx);
  const fire = (type: string, e: unknown) => docHandlers.get(type)?.forEach((fn) => fn(e));
  return {
    posted,
    scrolls: () => posted.filter((a) => a.kind === "scroll"),
    scrollWindow(y: number, x = 0) {
      ctx.scrollX = x;
      ctx.scrollY = y;
      fire("scroll", { target: document });
    },
    scrollEl(el: ReturnType<typeof fakeEl>, y: number) {
      el.scrollTop = y;
      fire("scroll", { target: el });
    },
    click(el: ReturnType<typeof fakeEl>) {
      fire("click", { target: el, composedPath: () => [el], clientX: 5, clientY: 6 });
    },
    key(el: ReturnType<typeof fakeEl>, key: string, repeat = false) {
      fire("keydown", { target: el, composedPath: () => [el], key, repeat });
    },
    pagehide: () => winHandlers.get("pagehide")?.forEach((fn) => fn({})),
    flush: () => runInContext("__lookhereFlush()", ctx),
  };
}

describe("scroll gestures (listener, fake timers)", () => {
  const T0 = 1_000_000;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  it("smooth gesture: one action at the start, end position, ticks every 100 px", () => {
    const p = page();
    for (let i = 1; i <= 25; i++) {
      p.scrollWindow(i * 20); // 20 px per 16 ms, up to 500 px
      if (i < 25) vi.advanceTimersByTime(16);
    }
    expect(p.scrolls()).toHaveLength(0); // posted at the end of the gesture only
    vi.advanceTimersByTime(150);
    expect(p.scrolls()).toEqual([
      // Tick 0 at y=20, then at y=120 (i=6), 220, 320, 420.
      { kind: "scroll", selector: "window", ts: T0, x: 0, y: 500, fromX: 0, fromY: 0, durMs: 384, ticks: [0, 80, 160, 240, 320] },
    ]);
  });

  it("instant jump: ticks [0], durMs 0", () => {
    const p = page();
    p.scrollWindow(1000);
    vi.advanceTimersByTime(200);
    expect(p.scrolls()).toEqual([
      { kind: "scroll", selector: "window", ts: T0, x: 0, y: 1000, fromX: 0, fromY: 0, durMs: 0, ticks: [0] },
    ]);
  });

  it("a gap of 150 ms or more starts a new gesture; a shorter gap does not", () => {
    const p = page();
    p.scrollWindow(10);
    vi.advanceTimersByTime(140);
    p.scrollWindow(20); // 140 ms gap: same gesture
    vi.advanceTimersByTime(200);
    p.scrollWindow(30); // 200 ms gap: new gesture
    vi.advanceTimersByTime(150);
    const s = p.scrolls();
    expect(s.map((a) => [a.ts - T0, a.fromY, a.y, a.durMs])).toEqual([
      [0, 0, 20, 140],
      [340, 20, 30, 0],
    ]);
  });

  it("a gesture ends when it reaches 3 s; the next event starts a new one", () => {
    const p = page();
    for (let i = 0; i <= 35; i++) {
      p.scrollWindow(i * 10);
      if (i < 35) vi.advanceTimersByTime(100);
    }
    vi.advanceTimersByTime(150);
    const s = p.scrolls();
    expect(s.map((a) => [a.ts - T0, a.fromY, a.y, a.durMs])).toEqual([
      [0, 0, 290, 2900],
      [3000, 290, 350, 500],
    ]);
  });

  it("ticks stop at 40", () => {
    const p = page();
    for (let i = 1; i <= 60; i++) {
      p.scrollWindow(i * 100);
      vi.advanceTimersByTime(40);
    }
    vi.advanceTimersByTime(150);
    const s = p.scrolls();
    expect(s).toHaveLength(1);
    expect(s[0]!.ticks).toHaveLength(40);
    expect(s[0]!.ticks!.slice(0, 3)).toEqual([0, 40, 80]);
  });

  it("a scroll on another target ends the current gesture first", () => {
    const p = page();
    const list = fakeEl("list");
    p.scrollWindow(300);
    vi.advanceTimersByTime(50);
    p.scrollEl(list, 40);
    expect(p.scrolls()).toHaveLength(1); // window gesture posted at once
    vi.advanceTimersByTime(20);
    p.scrollEl(list, 260);
    vi.advanceTimersByTime(150);
    expect(p.scrolls()).toEqual([
      { kind: "scroll", selector: "window", ts: T0, x: 0, y: 300, fromX: 0, fromY: 0, durMs: 0, ticks: [0] },
      // An element seen for the first time: the start is the first event position.
      { kind: "scroll", selector: "#list", ts: T0 + 50, x: 0, y: 260, fromX: 0, fromY: 40, durMs: 20, ticks: [0, 10, 20] }, // 220 px in one event: 2 ticks
    ]);
  });

  it("__lookhereFlush posts an open gesture at once, and only once", () => {
    const p = page();
    p.scrollWindow(100);
    vi.advanceTimersByTime(30);
    p.scrollWindow(250);
    p.flush();
    expect(p.scrolls()).toEqual([
      { kind: "scroll", selector: "window", ts: T0, x: 0, y: 250, fromX: 0, fromY: 0, durMs: 30, ticks: [0, 30] },
    ]);
    vi.advanceTimersByTime(500);
    expect(p.scrolls()).toHaveLength(1);
  });

  it("pagehide posts an open gesture at once", () => {
    const p = page();
    p.scrollWindow(100);
    p.pagehide();
    expect(p.scrolls()).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(p.scrolls()).toHaveLength(1);
  });

  it("horizontal scroll: ticks use |dx|", () => {
    const p = page();
    for (let i = 1; i <= 5; i++) {
      p.scrollWindow(0, i * 60); // x 60..300
      vi.advanceTimersByTime(10);
    }
    vi.advanceTimersByTime(150);
    // Tick 0 at x=60, then at x=180 (+120), x=300 (+120).
    expect(p.scrolls()).toEqual([
      { kind: "scroll", selector: "window", ts: T0, x: 300, y: 0, fromX: 0, fromY: 0, durMs: 40, ticks: [0, 20, 40] },
    ]);
  });

  it("a second gesture on the same element starts at the last position", () => {
    const p = page();
    const list = fakeEl("list");
    p.scrollEl(list, 40);
    p.scrollEl(list, 90);
    vi.advanceTimersByTime(200);
    p.scrollEl(list, 300);
    vi.advanceTimersByTime(200);
    expect(p.scrolls().map((a) => [a.selector, a.fromY, a.y])).toEqual([
      ["#list", 40, 90],
      ["#list", 90, 300],
    ]);
  });

  it("holding an arrow key: key repeats and scroll keys do not split the gesture", () => {
    const p = page();
    const body = fakeEl("main");
    for (let i = 1; i <= 10; i++) {
      p.key(body, "ArrowDown", i > 1);
      p.scrollWindow(i * 40);
      vi.advanceTimersByTime(30);
    }
    p.key(body, "PageDown");
    p.scrollWindow(800);
    vi.advanceTimersByTime(200);
    const s = p.scrolls();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ fromY: 0, y: 800, durMs: 300 });
    expect(p.posted.filter((a) => a.kind === "keypress")).toHaveLength(11);
  });

  it("a click or keypress during a gesture ends it first (order stays right)", () => {
    const p = page();
    const btn = fakeEl("save", "Save");
    p.scrollWindow(100);
    vi.advanceTimersByTime(30);
    p.click(btn);
    p.scrollWindow(200);
    vi.advanceTimersByTime(30);
    p.key(btn, "Enter");
    vi.advanceTimersByTime(500);
    expect(p.posted.map((a) => [a.kind, a.ts - T0])).toEqual([
      ["scroll", 0],
      ["click", 30],
      ["scroll", 30],
      ["keypress", 60],
    ]);
  });
});

describe("scroll gesture fields in the recorder", () => {
  /** A fake CDP session: enough for attachActions, and a way to call the binding. */
  async function attach() {
    const handlers = new Map<string, (p: unknown) => void>();
    const cdp = {
      on: (name: string, fn: (p: unknown) => void) => handlers.set(name, fn),
      send: async (method: string) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
        return {};
      },
    } as unknown as CDPSession;
    const clock = new Clock();
    clock.start();
    const out: ActionEvent[] = [];
    await attachActions(cdp, clock, (e) => out.push(e as ActionEvent), new Sanitizer(DEFAULT_RULES));
    const call = (a: object) =>
      handlers.get("Runtime.bindingCalled")!({ name: "__lookhereAction", executionContextId: 7, payload: JSON.stringify(a) });
    return { out, call };
  }

  it("passes fromX, fromY, durMs and ticks through", async () => {
    const r = await attach();
    r.call({ kind: "scroll", selector: "window", x: 0, y: 900, fromX: 0, fromY: 100, durMs: 420, ticks: [0, 60, 130], ts: Date.now() });
    expect(r.out[0]).toMatchObject({ kind: "scroll", x: 0, y: 900, fromX: 0, fromY: 100, durMs: 420, ticks: [0, 60, 130] });
  });

  it("drops bad values: rounds durMs and ticks, keeps 40 ticks at most", async () => {
    const r = await attach();
    const ticks = [0, 10.4, -5, "x", Number.NaN, ...Array.from({ length: 50 }, (_, i) => 20 + i)];
    r.call({ kind: "scroll", selector: "window", y: 5, fromY: "a", fromX: Infinity, durMs: 12.6, ticks });
    const e = r.out[0]!;
    expect(e.fromX).toBeUndefined();
    expect(e.fromY).toBeUndefined();
    expect(e.durMs).toBe(13);
    expect(e.ticks).toHaveLength(40);
    expect(e.ticks!.slice(0, 3)).toEqual([0, 10, 20]);
    r.call({ kind: "scroll", selector: "window", y: 5, durMs: -3, ticks: "no" });
    expect(r.out[1]!.durMs).toBeUndefined();
    expect(r.out[1]!.ticks).toBeUndefined();
  });

  it("gesture fields only on scroll actions", async () => {
    const r = await attach();
    r.call({ kind: "click", selector: "#b", x: 1, y: 2, fromX: 3, fromY: 4, durMs: 5, ticks: [0] });
    expect(r.out[0]).not.toHaveProperty("fromX");
    expect(r.out[0]).not.toHaveProperty("ticks");
  });

  it("scaleAction scales fromX/fromY like scroll x/y (page offsets, not clipped)", () => {
    const e: ActionEvent = { t: 0, type: "action", kind: "scroll", selector: "window", x: 10, y: 4000, fromX: 0, fromY: 3000, durMs: 100, ticks: [0] };
    scaleAction(e, { size: { width: 640, height: 400 }, scale: { x: 0.5, y: 0.5 } });
    expect([e.x, e.y, e.fromX, e.fromY, e.durMs]).toEqual([5, 2000, 0, 1500, 100]);
  });
});
