import { EventEmitter } from "node:events";
import type { RecordingEvent } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import { describe, expect, it } from "vitest";
import { Clock } from "../src/capture/clock.js";
import { attachNavigation } from "../src/capture/navigation.js";
import { DEFAULT_RULES, Sanitizer } from "../src/sanitize.js";

type Entry = { id: number; url: string; transitionType: string };
type History = { currentIndex: number; entries: Entry[] };

/** CDP stub: answers `Page.getNavigationHistory` from `history` (or never, when `stuck`). */
function fakeCdp(history: History, o: { stuck?: boolean; fail?: boolean } = {}) {
  const cdp = new EventEmitter() as CDPSession & EventEmitter;
  const calls: string[] = [];
  (cdp as unknown as { send: (m: string) => Promise<unknown> }).send = (m: string) => {
    calls.push(m);
    if (m === "Page.getFrameTree") return Promise.resolve({ frameTree: { frame: { id: "main" } } });
    if (m === "Page.getNavigationHistory") {
      if (o.stuck) return new Promise(() => {});
      if (o.fail) return Promise.reject(new Error("gone"));
      return Promise.resolve(structuredClone(history));
    }
    return Promise.resolve({});
  };
  return { cdp, calls };
}

const nav = (cdp: EventEmitter, url: string, parentId?: string, loaderId?: string) =>
  cdp.emit("Page.frameNavigated", {
    frame: { id: parentId ? "sub" : "main", url, ...(parentId ? { parentId } : {}), ...(loaderId ? { loaderId } : {}) },
  });
const started = (cdp: EventEmitter, url: string, loaderId: string, o: { frameId?: string; navigationType?: string } = {}) =>
  cdp.emit("Page.frameStartedNavigating", { frameId: o.frameId ?? "main", url, loaderId, navigationType: o.navigationType ?? "differentDocument" });

async function setup(history: History, o: { stuck?: boolean; fail?: boolean; timeoutMs?: number; clock?: Clock } = {}) {
  const { cdp, calls } = fakeCdp(history, o);
  const clock = o.clock ?? new Clock();
  clock.start();
  const events: RecordingEvent[] = [];
  const n = await attachNavigation(cdp, clock, (e) => events.push(e), new Sanitizer(DEFAULT_RULES), { historyTimeoutMs: o.timeoutMs ?? 1000 });
  return { cdp, calls, events, n, clock };
}

const e = (id: number, url: string, transitionType = "link"): Entry => ({ id, url, transitionType });
const causes = (events: RecordingEvent[]) => events.map((x) => (x.type === "navigation" ? x.cause : undefined));

describe("navigation cause", () => {
  it("maps transitionType for new entries: typed, link, form, reload, other", async () => {
    const h: History = { currentIndex: 0, entries: [e(1, "about:blank", "typed")] };
    const { cdp, events, n } = await setup(h);
    const push = async (entry: Entry) => {
      h.entries.push(entry);
      h.currentIndex = h.entries.length - 1;
      nav(cdp, entry.url);
      await n.flush();
    };
    await push(e(2, "http://a.test/", "typed"));
    await push(e(3, "http://a.test/b", "link"));
    await push(e(4, "http://a.test/c", "form_submit"));
    await push(e(5, "http://a.test/d", "address_bar"));
    await push(e(6, "http://a.test/e", "auto_toplevel"));
    // Reload: same list, same index.
    h.entries[h.currentIndex]!.transitionType = "reload";
    nav(cdp, "http://a.test/e");
    await n.flush();
    expect(causes(events)).toEqual(["typed", "link", "form", "typed", "other", "reload"]);
  });

  it("back: lower index, same entries; forward: higher index, no new entry", async () => {
    const h: History = { currentIndex: 1, entries: [e(1, "http://a.test/"), e(2, "http://a.test/b")] };
    const { cdp, events, n } = await setup(h);
    h.currentIndex = 0;
    nav(cdp, "http://a.test/");
    await n.flush();
    h.currentIndex = 1;
    nav(cdp, "http://a.test/b");
    await n.flush();
    expect(causes(events)).toEqual(["back", "forward"]);
  });

  it("keeps t from the frameNavigated moment, not from the answer", async () => {
    const h: History = { currentIndex: 0, entries: [e(1, "http://a.test/", "typed")] };
    const { cdp, events, n, clock } = await setup(h);
    nav(cdp, "http://a.test/");
    const t0 = clock.now();
    await new Promise((r) => setTimeout(r, 30));
    await n.flush();
    expect(events).toHaveLength(1);
    expect(events[0]!.t).toBeLessThanOrEqual(t0 + 1);
    expect(events[0]).toMatchObject({ type: "navigation", kind: "load", url: "http://a.test/", cause: "typed" });
  });

  it("spa in the gap of a pending load: kept in order after the load, keeps its t", async () => {
    const h: History = { currentIndex: 0, entries: [e(1, "http://a.test/")] };
    const { cdp, events, n, clock } = await setup(h, { stuck: true, timeoutMs: 20 });
    nav(cdp, "http://a.test/");
    cdp.emit("Page.navigatedWithinDocument", { frameId: "main", url: "http://a.test/#x" });
    const t0 = clock.now();
    // Nothing sinks out of order while the history read is pending.
    expect(events).toEqual([]);
    await n.flush();
    // Timed out: the load still comes, without a cause, then the spa.
    expect(events.map((x) => x.type === "navigation" && x.kind)).toEqual(["load", "spa"]);
    expect(events[0]).not.toHaveProperty("cause");
    expect(events[1]!.t).toBeLessThanOrEqual(t0 + 1);
  });

  it("flush waits for loads that come while it waits", async () => {
    const h: History = { currentIndex: 0, entries: [e(1, "http://a.test/", "typed")] };
    const { cdp, events, n } = await setup(h, { stuck: true, timeoutMs: 30 });
    nav(cdp, "http://a.test/");
    const f = n.flush();
    setTimeout(() => nav(cdp, "http://a.test/b"), 10);
    await f;
    expect(events.map((x) => x.type === "navigation" && x.url)).toEqual(["http://a.test/", "http://a.test/b"]);
  });

  it("history error: load without cause; sub frames are ignored", async () => {
    const { cdp, events, n } = await setup({ currentIndex: 0, entries: [] }, { fail: true });
    nav(cdp, "http://a.test/frame", "main");
    nav(cdp, "http://a.test/");
    await n.flush();
    expect(events).toHaveLength(1);
    expect(events[0]).not.toHaveProperty("cause");
  });
});

/** A clock the test sets by hand (no timing flakes on a busy machine). */
function manualClock() {
  const c = new Clock();
  let now = 0;
  c.now = () => now;
  return { clock: c, set: (ms: number) => void (now = ms) };
}

describe("navigation startT", () => {
  it("load: startT = frameStartedNavigating time of the same loader, before t", async () => {
    const h: History = { currentIndex: 0, entries: [e(1, "http://a.test/", "typed")] };
    const m = manualClock();
    const { cdp, events, n } = await setup(h, { clock: m.clock });
    m.set(1000);
    started(cdp, "http://a.test/", "L1");
    m.set(1340);
    nav(cdp, "http://a.test/", undefined, "L1");
    await n.flush();
    expect(events[0]).toMatchObject({ t: 1340, startT: 1000, cause: "typed" });
  });

  it("no startT for another loader, a sub frame start, a same-document start, or an spa change", async () => {
    const h: History = { currentIndex: 0, entries: [e(1, "http://a.test/", "link")] };
    const { cdp, events, n } = await setup(h);
    started(cdp, "http://a.test/f", "S1", { frameId: "sub" });
    started(cdp, "http://a.test/#x", "L0", { navigationType: "sameDocument" });
    cdp.emit("Page.navigatedWithinDocument", { frameId: "main", url: "http://a.test/#x" });
    nav(cdp, "http://a.test/", undefined, "L0");
    started(cdp, "http://a.test/b", "L2");
    nav(cdp, "http://a.test/b", undefined, "L3");
    nav(cdp, "http://a.test/c");
    await n.flush();
    expect(events).toHaveLength(4);
    for (const x of events) expect(x).not.toHaveProperty("startT");
  });

  it("a redirect keeps the first start (same loader, started twice)", async () => {
    const h: History = { currentIndex: 0, entries: [e(1, "http://a.test/", "typed")] };
    const m = manualClock();
    const { cdp, events, n } = await setup(h, { clock: m.clock });
    m.set(500);
    started(cdp, "http://a.test/old", "L1");
    m.set(600);
    started(cdp, "http://a.test/new", "L1");
    m.set(700);
    nav(cdp, "http://a.test/new", undefined, "L1");
    await n.flush();
    expect(events[0]).toMatchObject({ t: 700, startT: 500 });
  });
});
