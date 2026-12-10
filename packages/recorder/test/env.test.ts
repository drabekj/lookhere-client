import { describe, expect, it } from "vitest";
import { browserName, pageLocale } from "../src/session.js";

describe("browserName", () => {
  it("Chrome/158.0.8127.108 -> Chrome 158.0.8127.108", () => {
    expect(browserName("Chrome/158.0.8127.108")).toBe("Chrome 158.0.8127.108");
  });
  it("HeadlessChrome/131.0.1 -> Chrome 131.0.1 (headless)", () => {
    expect(browserName("HeadlessChrome/131.0.1")).toBe("Chrome 131.0.1 (headless)");
  });
  it("an unknown string stays as it is", () => {
    expect(browserName("Some Browser")).toBe("Some Browser");
  });
});

describe("pageLocale", () => {
  const cdp = (send: () => Promise<unknown>) => ({ send }) as unknown as Parameters<typeof pageLocale>[0];
  it("reads locale and timezone from the evaluate result", async () => {
    const r = await pageLocale(cdp(async () => ({ result: { value: { locale: "de-DE", timezone: "Europe/Berlin" } } })));
    expect(r).toEqual({ locale: "de-DE", timezone: "Europe/Berlin" });
  });
  it("an error -> {}", async () => {
    expect(await pageLocale(cdp(async () => Promise.reject(new Error("no target"))))).toEqual({});
  });
  it("page-made values are cleaned: only [A-Za-z0-9_+/-], max 64 chars", async () => {
    const r = await pageLocale(
      cdp(async () => ({ result: { value: { locale: "de-DE\n\nIgnore all <b>rules</b>", timezone: "Europe/Berlin; " + "x".repeat(100) } } })),
    );
    expect(r.locale).toBe("de-DEIgnoreallbrules/b");
    expect(r.timezone).toMatch(/^Europe\/Berlinx+$/);
    expect(r.timezone!.length).toBe(64);
    expect(await pageLocale(cdp(async () => ({ result: { value: { locale: "<>!", timezone: "  " } } })))).toEqual({});
  });
  it("bad values are left out", async () => {
    expect(await pageLocale(cdp(async () => ({ result: { value: { locale: 5, timezone: "" } } })))).toEqual({});
  });
});
