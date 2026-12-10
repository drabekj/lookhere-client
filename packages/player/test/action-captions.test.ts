import { describe, expect, it } from "vitest";
import type { RecordingEvent } from "@lookhere/format/browser";
import { CAPTION_MS, TRAIL_GAP_MS, actionCaptions, captionAt, captionTrail, selectorName, shortUrl } from "../src/player/actionCaptions";

const ENV = "http://x.test/";

function line(e: RecordingEvent[]): string[] {
  return actionCaptions(e, ENV).map((c) => [c.verb, c.object].filter(Boolean).join(" "));
}

describe("actionCaptions", () => {
  it("choice controls: select names the option, checkbox and radio say Checked / Selected (1.6.0)", () => {
    const events: RecordingEvent[] = [
      { t: 1000, type: "action", kind: "click", selector: "#size", label: "Size" },
      { t: 1600, type: "action", kind: "input", selector: "#size", label: "Size", control: "select", value: "500", text: "500 ml - 24,99 €" },
      { t: 5000, type: "action", kind: "click", selector: "#gift", label: "Gift wrap" },
      { t: 5100, type: "action", kind: "input", selector: "#gift", label: "Gift wrap", control: "checkbox", value: "true" },
      { t: 9000, type: "action", kind: "input", selector: "#gift", label: "Gift wrap", control: "checkbox", value: "false" },
      { t: 13000, type: "action", kind: "input", selector: "#express", label: "Express", control: "radio", value: "true" },
      { t: 17000, type: "action", kind: "input", selector: "#country", label: "Country", control: "select", value: "x", masked: true },
      // Old recordings (no control): unchanged.
      { t: 21000, type: "action", kind: "input", selector: "#size", label: "Size", value: "500" },
    ];
    expect(line(events)).toEqual([
      "Selected 500 ml - 24,99 € in Size",
      "Checked Gift wrap",
      "Unchecked Gift wrap",
      "Selected Express",
      "Selected an option in Country",
      "Typed into Size",
    ]);
  });

  it("a typical run: open, click, type, enter, back, reload", () => {
    const events: RecordingEvent[] = [
      { t: 0, type: "navigation", kind: "load", url: "http://x.test/items?token=abc" },
      { t: 900, type: "action", kind: "scroll", selector: "window", x: 0, y: 400 },
      { t: 1200, type: "action", kind: "click", selector: 'button:has-text("Edit item")', text: "Edit item", x: 10, y: 20 },
      { t: 2500, type: "action", kind: "input", selector: "#itemName", value: "Blue chair" },
      { t: 3600, type: "action", kind: "keypress", selector: "#itemName", value: "Enter" },
      { t: 6000, type: "navigation", kind: "load", url: "http://x.test/items", cause: "back" },
      { t: 8000, type: "navigation", kind: "load", url: "http://x.test/items", cause: "reload" },
    ];
    expect(line(events)).toEqual([
      "Opened x.test/items",
      'Clicked "Edit item"',
      "Typed into item name",
      "Pressed Enter",
      "Went back",
      "Reloaded",
    ]);
    const caps = actionCaptions(events, ENV);
    expect(caps.map((c) => c.icon)).toEqual(["open", "click", "type", "enter", "back", "reload"]);
    // Shown for CAPTION_MS, or until the next one.
    expect(caps[0]).toMatchObject({ t: 0, until: 1200 });
    expect(caps[1]).toMatchObject({ t: 1200, until: 2500 });
    expect(caps[4]).toMatchObject({ t: 6000, until: 6000 + CAPTION_MS });
  });

  it("never shows a typed or masked value", () => {
    const events: RecordingEvent[] = [
      { t: 100, type: "action", kind: "input", selector: "#password", value: "•••", masked: true },
      { t: 4000, type: "action", kind: "input", selector: "#email", value: "jan@x.test" },
    ];
    const text = JSON.stringify(actionCaptions(events, ENV));
    expect(text).not.toContain("•••");
    expect(text).not.toContain("jan@x.test");
    expect(line(events)).toEqual(["Typed into password", "Typed into email"]);
  });

  it("collapses inputs into the same field within 1.5 s, and keeps it up until the last one", () => {
    const events: RecordingEvent[] = [
      { t: 1000, type: "action", kind: "input", selector: "#q", value: "b" },
      { t: 2000, type: "action", kind: "input", selector: "#q", value: "bl" },
      { t: 3200, type: "action", kind: "input", selector: "#q", value: "blue" },
      { t: 5000, type: "action", kind: "input", selector: "#q", value: "blue c" },
      { t: 5500, type: "action", kind: "input", selector: '[aria-label="City"]', value: "Prague" },
    ];
    const caps = actionCaptions(events, ENV);
    expect(caps.map((c) => [c.t, c.object])).toEqual([
      [1000, "q"],
      [5000, "q"],
      [5500, '"City"'],
    ]);
    expect(caps[0]!.until).toBe(3200 + CAPTION_MS);
  });

  it("click with no text names the element by its selector", () => {
    const events: RecordingEvent[] = [
      { t: 0, type: "action", kind: "click", selector: '[data-testid="save-btn"]' },
      { t: 2000, type: "action", kind: "click", selector: "div.toolbar > a.icon" },
      { t: 4000, type: "action", kind: "click", selector: "div.card > span" },
      { t: 6000, type: "action", kind: "click", selector: "#saveButton" },
    ];
    expect(line(events)).toEqual(['Clicked "save-btn"', "Clicked link", "Clicked element", "Clicked save button"]);
  });

  it("trims long click text to 32 chars", () => {
    const text = "Download the full quarterly report as PDF";
    const [c] = actionCaptions([{ t: 0, type: "action", kind: "click", selector: "a.dl", text }], ENV);
    expect(c!.object!.length).toBeLessThanOrEqual(34);
    expect(c!.object!.endsWith('…"')).toBe(true);
  });

  it("click with a label names the field, not its value", () => {
    const events: RecordingEvent[] = [
      { t: 0, type: "action", kind: "click", selector: 'div:has-text("279 231.68999999994")', text: "279 231.68999999994", label: "Line Items Sum" },
      { t: 2000, type: "action", kind: "input", selector: "#vendor", value: "Acme", label: "Vendor name" },
    ];
    expect(line(events)).toEqual(["Clicked Line Items Sum", "Typed into Vendor name"]);
  });

  it("click with value-like text and no label: never the value", () => {
    const events: RecordingEvent[] = [
      { t: 0, type: "action", kind: "click", selector: 'div:has-text("279 231.68999999994")', text: "279 231.68999999994" },
      { t: 2000, type: "action", kind: "click", selector: "#amount", text: "1,234.50 EUR" },
      { t: 4000, type: "action", kind: "click", selector: "div.cell > span", text: "12/05/2026" },
      { t: 6000, type: "action", kind: "click", selector: 'div:has-text("Lorem ipsum dolor sit amet consectetur")', text: "Lorem ipsum dolor sit amet consectetur" },
    ];
    expect(line(events)).toEqual(["Clicked a field", "Clicked amount", "Clicked a field", "Clicked a field"]);
  });

  it("id selector (unknown tag): long text stays, only value-like text is dropped", () => {
    const text = "Download the full quarterly report as PDF";
    const events: RecordingEvent[] = [
      { t: 0, type: "action", kind: "click", selector: "#dl", text },
      { t: 2000, type: "action", kind: "click", selector: "#amount", text: "1,234.50 EUR" },
    ];
    const caps = actionCaptions(events, ENV);
    expect(caps[0]!.object!.startsWith('"Download')).toBe(true);
    expect(caps[1]!.object).toBe("amount");
  });

  it("click on a button with text keeps the text", () => {
    const [c] = actionCaptions([{ t: 0, type: "action", kind: "click", selector: "#go", text: "Go now" }], ENV);
    expect(c!.object).toBe('"Go now"');
  });

  it("key names: Enter, Escape, shortcuts", () => {
    const events: RecordingEvent[] = [
      { t: 0, type: "action", kind: "keypress", selector: "body", value: "Escape" },
      { t: 2000, type: "action", kind: "keypress", selector: "body", value: "Control+Shift+k" },
    ];
    expect(line(events)).toEqual(["Pressed Escape", "Pressed Ctrl+Shift+K"]);
    expect(actionCaptions(events, ENV)[0]!.icon).toBe("key");
  });

  it("navigation by cause", () => {
    const events: RecordingEvent[] = [
      { t: 0, type: "navigation", kind: "load", url: "http://x.test/", cause: "typed" },
      { t: 2000, type: "navigation", kind: "load", url: "http://x.test/cart/", cause: "link" },
      { t: 4000, type: "navigation", kind: "load", url: "http://x.test/checkout", cause: "form" },
      { t: 6000, type: "navigation", kind: "load", url: "http://x.test/cart", cause: "forward" },
      { t: 8000, type: "navigation", kind: "load", url: "http://pay.other.test/session/1?k=secret", cause: "other" },
    ];
    expect(line(events)).toEqual([
      "Opened x.test",
      "Page loaded: /cart",
      "Page loaded: /checkout",
      "Went forward",
      "Page loaded: pay.other.test/session/1",
    ]);
  });

  it("spa: skipped right after an action, shown when nothing happened in the 1 s before", () => {
    const events: RecordingEvent[] = [
      { t: 1000, type: "action", kind: "click", selector: "a.tab", text: "Orders" },
      { t: 1600, type: "navigation", kind: "spa", url: "http://x.test/orders" },
      { t: 5000, type: "navigation", kind: "spa", url: "http://x.test/orders/42" },
    ];
    expect(line(events)).toEqual(['Clicked "Orders"', "Moved to /orders/42"]);
  });

  it("spa: no second caption when the app rewrites the URL of the page that just loaded", () => {
    const events: RecordingEvent[] = [
      { t: 1000, type: "navigation", kind: "load", url: "http://x.test/doc/7" },
      { t: 3600, type: "navigation", kind: "spa", url: "http://x.test/doc/7?tab=1" },
      { t: 6000, type: "navigation", kind: "spa", url: "http://x.test/doc/8" },
    ];
    expect(line(events)).toEqual(["Opened x.test/doc/7", "Moved to /doc/8"]);
  });

  it("sorts events by t and skips scroll", () => {
    const events: RecordingEvent[] = [
      { t: 3000, type: "action", kind: "click", selector: "#b" },
      { t: 1000, type: "action", kind: "click", selector: "#a" },
      { t: 2000, type: "action", kind: "scroll", selector: "window" },
    ];
    expect(actionCaptions(events, ENV).map((c) => c.t)).toEqual([1000, 3000]);
  });
});

describe("captionAt", () => {
  const caps = actionCaptions(
    [
      { t: 1000, type: "action", kind: "click", selector: "#a" },
      { t: 2000, type: "action", kind: "click", selector: "#b" },
      { t: 9000, type: "action", kind: "click", selector: "#c" },
    ],
    ENV,
  );
  it("finds the caption on screen, or none", () => {
    expect(captionAt(caps, 500)).toBeUndefined();
    expect(captionAt(caps, 1000)?.object).toBe("a");
    expect(captionAt(caps, 1999)?.object).toBe("a");
    expect(captionAt(caps, 2000)?.object).toBe("b");
    expect(captionAt(caps, 2000 + CAPTION_MS)).toBeUndefined();
    expect(captionAt(caps, 9500)?.object).toBe("c");
    expect(captionAt([], 0)).toBeUndefined();
  });
});

describe("helpers", () => {
  it("selectorName and shortUrl", () => {
    expect(selectorName('[aria-label="Say \\"hi\\""]')).toBe('"Say "hi""');
    expect(selectorName("textarea")).toBe("field");
    expect(shortUrl("http://x.test/a/b/?q=1#h", ENV)).toBe("/a/b");
    expect(shortUrl("http://x.test/a", ENV, true)).toBe("x.test/a");
    expect(shortUrl("not a url?x=1", ENV)).toBe("not a url");
    // A hash route stays; a hash with "=" or "&" can hold a token, so it goes.
    expect(shortUrl("http://x.test/app#/items/42", ENV)).toBe("/app#/items/42");
    expect(shortUrl("http://x.test/#/cart", ENV)).toBe("/#/cart");
    expect(shortUrl("http://x.test/app#/cb?token=abc", ENV)).toBe("/app");
    expect(shortUrl("http://x.test/app#access_token=abc&x=1", ENV)).toBe("/app");
    expect(shortUrl("http://x.test/app#section", ENV)).toBe("/app");
  });

  it("selectorName unescapes CSS.escape output", () => {
    expect(selectorName("#\\31 abc")).toBe("1abc");
    expect(selectorName("#user\\.name")).toBe("user name");
  });
});

describe("captionTrail", () => {
  const c = (t: number, until: number) => ({ t, until, icon: "click" as const, verb: `at ${t}` });

  it("nothing when no caption shows", () => {
    expect(captionTrail([c(0, 1000)], 1500)).toEqual({});
    expect(captionTrail([], 0)).toEqual({});
  });

  it("previous stays when it ended less than TRAIL_GAP_MS before the current started", () => {
    const caps = [c(0, 500), c(500, 2300)];
    expect(captionTrail(caps, 600)).toEqual({ current: caps[1], previous: caps[0] });
    const gap = [c(0, 1000), c(1000 + TRAIL_GAP_MS - 1, 4000)];
    expect(captionTrail(gap, 2500).previous).toBe(gap[0]);
  });

  it("no previous after a long gap, or for the first caption", () => {
    const caps = [c(0, 1000), c(1000 + TRAIL_GAP_MS, 5000)];
    expect(captionTrail(caps, 2300)).toEqual({ current: caps[1] });
    expect(captionTrail(caps, 10)).toEqual({ current: caps[0] });
  });

  it("only one previous (max 2 chips)", () => {
    const caps = [c(0, 300), c(300, 600), c(600, 2400)];
    expect(captionTrail(caps, 700)).toEqual({ current: caps[2], previous: caps[1] });
  });
});
