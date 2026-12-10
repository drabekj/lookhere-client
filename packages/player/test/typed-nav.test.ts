import { describe, expect, it } from "vitest";
import type { RecordingEvent } from "@lookhere/format/browser";
import { soundPlan } from "../src/player/soundPlan";
import { shortUrl } from "../src/player/actionCaptions";
import {
  ADDRESS_FADE_MS, ADDRESS_HOLD_MS, addressAt, addressText, safePath, typedNavTimeline, type TypedNav,
} from "../src/player/typedNav";

const click = (t: number) => ({ t, type: "action", kind: "click", selector: "#a", x: 1, y: 1 }) as RecordingEvent;
const typed = (S: number, url = "https://app.test/queues/27/settings/fields", t = S + 300) =>
  ({ t, type: "navigation", kind: "load", url, cause: "typed", startT: S }) as RecordingEvent;

describe("typedNavTimeline", () => {
  it("gives the submit S, the commit t, the url and the key times of each typed load", () => {
    const [n] = typedNavTimeline([typed(5000)]);
    expect(n!.S).toBe(5000);
    expect(n!.t).toBe(5300);
    expect(n!.url).toBe("https://app.test/queues/27/settings/fields");
    expect(n!.keys.length).toBeGreaterThanOrEqual(6);
    expect(n!.keys.at(-1)!.t).toBe(5000 - 120);
    const ts = n!.keys.map((k) => k.t);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
  });

  it("has the same key and submit times as soundPlan (one source of timing)", () => {
    const events = [typed(400), click(1000), typed(1360), typed(1290 + 1000 + 300), typed(9876), { t: 12000, type: "navigation", kind: "load", url: "https://a.test/", cause: "typed" } as RecordingEvent];
    const plan = soundPlan(events, []);
    const navs = typedNavTimeline(events);
    expect(plan.filter((s) => s.kind === "key").map((s) => s.t)).toEqual(navs.flatMap((n) => n.keys.map((k) => k.t)));
    expect(plan.filter((s) => s.kind === "submit" && s.rate === 1).map((s) => s.t)).toEqual(navs.map((n) => n.S));
  });

  it("has no keys when the room is too short, and skips links, spa and about: pages", () => {
    const navs = typedNavTimeline([
      click(1000),
      typed(1200),
      { t: 3000, type: "navigation", kind: "load", url: "https://a.test/", cause: "link" } as RecordingEvent,
      { t: 4000, type: "navigation", kind: "spa", url: "https://a.test/b" } as RecordingEvent,
      typed(5000, "about:blank"),
    ]);
    expect(navs).toHaveLength(1);
    expect(navs[0]!.keys).toEqual([]);
  });
});

describe("addressText", () => {
  it("shows origin and path, never a query value: any query is an ellipsis", () => {
    expect(addressText("https://app.test/queues/27/")).toBe("https://app.test/queues/27");
    expect(addressText("https://app.test/")).toBe("https://app.test");
    expect(addressText("https://app.test/doc?page=2")).toBe("https://app.test/doc?…");
    expect(addressText("https://app.test/u?email=a@b.io")).toBe("https://app.test/u?…");
    expect(addressText("https://app.test/s?q=name")).toBe("https://app.test/s?…");
    expect(addressText("https://app.test/doc?datapointPath=7834591869,7834592021")).toBe("https://app.test/doc?…");
    expect(addressText("https://app.test/cb?token=abc")).toBe("https://app.test/cb?…");
    expect(addressText("https://app.test/#/items")).toBe("https://app.test/#/items");
    expect(addressText(`https://app.test/${"a".repeat(100)}`).length).toBeLessThanOrEqual(64);
    expect(addressText(`https://app.test/${"a".repeat(100)}`).endsWith("…")).toBe(true);
  });
});

describe("safePath: token-like path segments", () => {
  it("hides long random, base64 or hex segments and mixed letter+digit segments of 16+ chars", () => {
    expect(safePath("/reset/eyJhbGciOiJIUzI1NiJ9abc/x")).toBe("/reset/…/x");
    expect(safePath("/f/0123456789abcdef0123")).toBe("/f/…");
    expect(safePath("/i/a1b2c3d4e5f6g7h8")).toBe("/i/…");
    expect(safePath("/d/550e8400-e29b-41d4-a716-446655440000")).toBe("/d/…");
    expect(safePath("/aaaaaaaaaaaaaaaaaaaaaaaa")).toBe("/…");
  });

  it("keeps ids, words and slugs", () => {
    expect(safePath("/document/43395881")).toBe("/document/43395881");
    expect(safePath("/queues/2750113/settings/fields")).toBe("/queues/2750113/settings/fields");
    expect(safePath("/invoice-processing-settings")).toBe("/invoice-processing-settings");
  });

  it("addressText and shortUrl hide the same segments", () => {
    expect(addressText("https://app.test/reset/a1b2c3d4e5f6g7h8")).toBe("https://app.test/reset/…");
    expect(shortUrl("https://app.test/reset/a1b2c3d4e5f6g7h8", undefined, true)).toBe("app.test/reset/…");
  });
});

describe("typedNavTimeline text", () => {
  it("computes the trimmed text once, on the nav", () => {
    expect(typedNavTimeline([typed(5000, "https://app.test/doc?x=1")])[0]!.text).toBe("https://app.test/doc?…");
  });
});

describe("addressAt", () => {
  const [n] = typedNavTimeline([typed(5000)]) as [TypedNav];
  const full = addressText(n.url);
  const K = n.keys.length;

  it("shows nothing before the first key and after the hold and fade", () => {
    expect(addressAt([n], n.keys[0]!.t - 1, false)).toBeUndefined();
    expect(addressAt([n], 5000 + ADDRESS_HOLD_MS + ADDRESS_FADE_MS, false)).toBeUndefined();
    expect(ADDRESS_HOLD_MS).toBe(600);
    expect(ADDRESS_FADE_MS).toBe(200);
  });

  it("reveals the URL in step with the key sounds, several chars per key, full at the last key", () => {
    const counts = n.keys.map((k) => addressAt([n], k.t, false)!.shown);
    counts.forEach((c, j) => expect(c).toBe(Math.ceil((full.length * (j + 1)) / K)));
    expect(counts.at(-1)).toBe(full.length);
    // Between two keys the text does not move.
    expect(addressAt([n], n.keys[1]!.t - 1, false)!.shown).toBe(counts[0]);
    expect(counts[0]).toBeGreaterThan(1);
    const a = addressAt([n], n.keys[2]!.t, false)!;
    expect(a.text).toBe(full);
    expect(a.phase).toBe("typing");
    expect(a.caret).toBe(true);
  });

  it("submits at exactly S: press and flash start, then hold the full URL, then fade", () => {
    expect(addressAt([n], 4999, false)!.phase).toBe("typing");
    const at = addressAt([n], 5000, false)!;
    expect(at.phase).toBe("submitted");
    expect(at.shown).toBe(full.length);
    expect(at.flash).toBe(1);
    expect(at.caret).toBe(false);
    expect(addressAt([n], 4999, false)!.flash).toBe(0);
    const mid = addressAt([n], 5120, false)!;
    expect(mid.press).toBeLessThan(1);
    expect(addressAt([n], 5000 + ADDRESS_HOLD_MS - 1, false)!.opacity).toBe(1);
    expect(addressAt([n], 5000 + ADDRESS_HOLD_MS + ADDRESS_FADE_MS / 2, false)!.opacity).toBeCloseTo(0.5, 5);
  });

  it("is a pure function of t: same input, same state", () => {
    expect(addressAt([n], 4900, false)).toEqual(addressAt([n], 4900, false));
  });

  it("no typing room: the full URL at S, then the same hold and fade", () => {
    const [short] = typedNavTimeline([click(1000), typed(1200)]) as [TypedNav];
    expect(addressAt([short], 1199, false)).toBeUndefined();
    const at = addressAt([short], 1200, false)!;
    expect(at.shown).toBe(at.text.length);
    expect(at.phase).toBe("submitted");
    expect(at.opacity).toBe(1);
    expect(at.flash).toBe(1);
    expect(addressAt([short], 1200 + ADDRESS_HOLD_MS + ADDRESS_FADE_MS, false)).toBeUndefined();
  });

  it("reduced motion: no typing, the full URL at S, no press or load line, fade only", () => {
    expect(addressAt([n], 4900, true)).toBeUndefined();
    const at = addressAt([n], 5000, true)!;
    expect(at.shown).toBe(full.length);
    expect(at.caret).toBe(false);
    expect(addressAt([n], 5120, true)!.press).toBe(1);
    expect(addressAt([n], 5300, true)!.load).toBe(0);
    expect(addressAt([n], 5000 + ADDRESS_HOLD_MS + ADDRESS_FADE_MS / 2, true)!.opacity).toBeCloseTo(0.5, 5);
  });

  it("the later navigation wins when two overlap", () => {
    const navs = typedNavTimeline([typed(400, "https://a.test/one", 420), typed(1000, "https://a.test/two", 1100)]);
    expect(addressAt(navs, 1000, false)!.text).toBe("https://a.test/two");
  });
});
