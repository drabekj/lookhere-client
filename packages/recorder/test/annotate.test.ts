import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRecording, type Annotation } from "@lookhere/format";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Annotations } from "../src/annotate.js";
import { startRecording, type LiveRecording } from "../src/index.js";
import { launchChrome, type LaunchedChrome } from "./chrome.js";
import { startFixture, type Fixture } from "./fixture/server.js";

describe("Annotations (no browser)", () => {
  it("ids a1, a2, ...; every add is saved at once", () => {
    const saved: Annotation[][] = [];
    const list = new Annotations("Claude", (l) => saved.push(structuredClone(l)));
    const a = list.add({ shape: "box", fromMs: 100, forMs: 3000, rect: { x: 1, y: 2, w: 3, h: 4 } });
    const b = list.add({ shape: "text", fromMs: 200, forMs: 500, rect: { x: 5, y: 6, w: 7, h: 8 }, text: "hi" });
    expect(a).toEqual({ id: "a1", fromMs: 100, toMs: 3100, shape: "box", rect: { x: 1, y: 2, w: 3, h: 4 }, author: "Claude" });
    expect(b).toMatchObject({ id: "a2", toMs: 700, text: "hi" });
    expect(saved).toHaveLength(2);
    expect(saved[1]!.map((x) => x.id)).toEqual(["a1", "a2"]);
  });

  it("a CSS rect before the first frame is held, then scaled and clipped when the frame comes", () => {
    let saved: Annotation[] = [];
    const list = new Annotations("Claude", (l) => (saved = structuredClone(l)));
    const held = list.add({ shape: "box", fromMs: 0, forMs: 1000, selector: "#x", cssRect: { x: 100, y: 50, w: 200, h: 40 } });
    const video = list.add({ shape: "blur", fromMs: 0, forMs: 1000, rect: { x: 10, y: 10, w: 20, h: 20 } });
    expect(list.pending).toBe(true);
    // Written at once (CSS px until the frame comes).
    expect(saved.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(held.selector).toBe("#x");

    list.onFirstFrame({ width: 500, height: 400 }, { x: 2, y: 2 });
    expect(list.pending).toBe(false);
    // 100..300 -> 200..600, clipped to 500 wide.
    expect(saved[0]!.rect).toEqual({ x: 200, y: 100, w: 300, h: 80 });
    expect(saved[0]!.selector).toBe("#x");
    // Video px rects do not change.
    expect(saved[1]!.rect).toEqual(video.rect);
  });

  it("a CSS rect after the first frame is scaled at once", () => {
    const list = new Annotations("Claude", () => {});
    list.onFirstFrame({ width: 1000, height: 800 }, { x: 1.5, y: 1.5 });
    const a = list.add({ shape: "box", fromMs: 0, forMs: 1000, cssRect: { x: 10, y: 10, w: 20, h: 21 } });
    expect(a.rect).toEqual({ x: 15, y: 15, w: 30, h: 32 });
  });
});

describe("Recording.addAnnotation (Chrome)", () => {
  let fixture: Fixture;
  let home: string;
  let chrome: LaunchedChrome;
  let browser: Browser | undefined;
  let rec: LiveRecording | undefined;

  beforeAll(async () => {
    delete process.env.LOOKHERE_AUTHOR;
    [fixture, home] = await Promise.all([startFixture(), mkdtemp(join(tmpdir(), "lookhere-home-"))]);
    chrome = await launchChrome();
  }, 45_000);

  afterEach(async () => {
    await rec?.stop().catch(() => {});
    rec = undefined;
    await browser?.close().catch(() => {});
    browser = undefined;
  }, 30_000);

  afterAll(async () => {
    await chrome?.close();
    await fixture?.close();
    if (home) await rm(home, { recursive: true, force: true });
  });

  async function start(): Promise<{ rec: LiveRecording; page: Page }> {
    rec = await startRecording({ cdp: String(chrome.port), title: "Annotate", url: `${fixture.url}/annotate`, home });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    const page = browser.contexts()[0]!.pages()[0]!;
    await page.waitForLoadState("load");
    return { rec, page };
  }

  /** Frame px per CSS px, once the first frame came (manifest viewport = frame size). */
  async function scaleOf(r: LiveRecording, page: Page): Promise<{ x: number; y: number }> {
    await expect.poll(async () => (await readRecording(r.dir)).manifest.env.viewport.width, { timeout: 5000 }).toBeGreaterThan(0);
    // Wait for the first frame: the viewport becomes the frame size (even numbers).
    await new Promise((res) => setTimeout(res, 500));
    const { viewport } = (await readRecording(r.dir)).manifest.env;
    const [w, h] = (await page.evaluate("[innerWidth, innerHeight]")) as number[];
    return { x: viewport.width / w!, y: viewport.height / h! };
  }

  const savedAnnotations = async (r: LiveRecording) =>
    JSON.parse(await readFile(join(r.dir, "annotations.json"), "utf8")) as Annotation[];

  it("rect annotation: id a1, author, fromMs/toMs, written to annotations.json at once", async () => {
    const { rec } = await start();
    const a = await rec.addAnnotation({ shape: "box", forMs: 3000, atMs: 1000, rect: { x: 10, y: 20, w: 30, h: 40 }, text: "Here" });
    expect(a).toEqual({
      id: "a1",
      fromMs: 1000,
      toMs: 4000,
      shape: "box",
      rect: { x: 10, y: 20, w: 30, h: 40 },
      text: "Here",
      author: "Claude",
    });
    expect(await savedAnnotations(rec)).toEqual([a]);
    const b = await rec.addAnnotation({ shape: "arrow", forMs: 500, rect: { x: 1, y: 1, w: 5, h: 5 } });
    expect(b.id).toBe("a2");
    expect(b.fromMs).toBeGreaterThan(0);
    expect(b.toMs).toBe(b.fromMs + 500);
  });

  it("selector on the fixture button gives its CSS box x scale; partly outside is clipped", async () => {
    const { rec, page } = await start();
    const s = await scaleOf(rec, page);
    const a = await rec.addAnnotation({ shape: "spotlight", forMs: 2000, selector: "#target" });
    expect(a.selector).toBe("#target");
    expect(a.rect.x).toBeCloseTo(100 * s.x, -0.5);
    expect(a.rect.y).toBeCloseTo(50 * s.y, -0.5);
    expect(a.rect.w).toBeCloseTo(200 * s.x, -0.5);
    expect(a.rect.h).toBeCloseTo(40 * s.y, -0.5);
    const edge = await rec.addAnnotation({ shape: "box", forMs: 2000, selector: "#edge" });
    expect(edge.rect.x).toBe(0);
    expect(edge.rect.w).toBeCloseTo(50 * s.x, -0.5);
    expect((await readRecording(rec.dir)).annotations).toHaveLength(2);
  });

  it("no match / hidden / off screen: clear error, nothing written", async () => {
    const { rec } = await start();
    await expect(rec.addAnnotation({ shape: "box", forMs: 1000, selector: "#nope" })).rejects.toThrow('No element matches "#nope".');
    await expect(rec.addAnnotation({ shape: "box", forMs: 1000, selector: "#gone" })).rejects.toThrow('Element "#gone" is hidden.');
    await expect(rec.addAnnotation({ shape: "box", forMs: 1000, selector: "#invisible" })).rejects.toThrow(
      'Element "#invisible" is hidden.',
    );
    await expect(rec.addAnnotation({ shape: "box", forMs: 1000, selector: "#far" })).rejects.toThrow(
      'Element "#far" is off screen; scroll to it first.',
    );
    expect(await savedAnnotations(rec)).toEqual([]);
  });

  it("both rect and selector, or neither: rejects", async () => {
    const { rec } = await start();
    await expect(
      rec.addAnnotation({ shape: "box", forMs: 1000, selector: "#target", rect: { x: 0, y: 0, w: 1, h: 1 } }),
    ).rejects.toThrow("exactly one of rect or selector");
    await expect(rec.addAnnotation({ shape: "box", forMs: 1000 })).rejects.toThrow("exactly one of rect or selector");
  });

  it("after stop: LiveRecording is stopped", async () => {
    const { rec } = await start();
    await rec.stop();
    await expect(rec.addAnnotation({ shape: "box", forMs: 1000, rect: { x: 0, y: 0, w: 1, h: 1 } })).rejects.toThrow(
      "Recording is stopped",
    );
  });
});
