import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Manifest, readRecording, type RecordingEvent } from "@lookhere/format";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startRecording, type LiveRecording } from "../src/index.js";
import { launchChrome, type LaunchedChrome } from "./chrome.js";
import { startFixture, type Fixture } from "./fixture/server.js";

type ActionEvent = Extract<RecordingEvent, { type: "action" }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("recording session", () => {
  let fixture: Fixture;
  let home: string;
  const chromes: LaunchedChrome[] = [];
  const drivers: Browser[] = [];
  const recordings: LiveRecording[] = [];
  let chrome: LaunchedChrome;

  beforeAll(async () => {
    delete process.env.LOOKHERE_AUTHOR;
    [fixture, home] = await Promise.all([startFixture(), mkdtemp(join(tmpdir(), "lookhere-home-"))]);
  });

  // Longer than launchChrome's own 30 s timeout, so a stuck start is cleaned up by it.
  beforeEach(async () => {
    chrome = await launchChrome();
    chromes.push(chrome);
  }, 45_000);

  afterEach(async () => {
    await Promise.all(recordings.splice(0).map((r) => r.stop().catch(() => {})));
    await Promise.all(drivers.splice(0).map((b) => b.close().catch(() => {})));
    await Promise.all(chromes.splice(0).map((c) => c.close()));
  }, 30_000);

  afterAll(async () => {
    await fixture?.close();
    if (home) await rm(home, { recursive: true, force: true });
  });

  /** A second CDP client that drives the recorded page (like an agent's Playwright script). */
  async function driver(): Promise<Page> {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    await page.waitForLoadState("load");
    return page;
  }

  async function start(opts: { url?: string } = {}): Promise<LiveRecording> {
    const rec = await startRecording({
      cdp: String(chrome.port),
      title: "Load button",
      url: opts.url ?? fixture.url,
      home,
    });
    recordings.push(rec);
    return rec;
  }

  it("start -> click #load -> addMark('1. load') -> stop: 1 mark, network >= 2, video, valid manifest", async () => {
    const rec = await start();
    expect(rec.dir).toBe(join(home, "recordings", rec.id));
    expect(rec.id).toMatch(/^lh_[0-9a-z]{26}$/);
    const page = await driver();
    await page.click("#load");
    await page.locator("#out").filter({ hasText: "ok=true" }).waitFor();
    rec.addMark({ label: "1. load", narration: "Click Load." });
    await sleep(300);
    const res = await rec.stop();

    expect(res).toMatchObject({ id: rec.id, dir: rec.dir, incomplete: false });
    expect(res.counts.marks).toBe(1);
    expect(res.counts.network).toBeGreaterThanOrEqual(2);
    expect(res.counts.actions).toBeGreaterThanOrEqual(1);
    expect(res.counts.navigations).toBeGreaterThanOrEqual(1);
    expect(res.durationMs).toBeGreaterThan(0);

    const ex = await readRecording(rec.dir);
    expect(ex.marks).toEqual([
      expect.objectContaining({ id: "m1", label: "1. load", narration: "Click Load.", author: "Claude" }),
    ]);
    expect(ex.events.filter((e) => e.type === "network").length).toBeGreaterThanOrEqual(2);
    expect(existsSync(join(rec.dir, "video.mp4"))).toBe(true);
    expect(Manifest.safeParse(ex.manifest).success).toBe(true);
    expect(ex.manifest).toMatchObject({
      id: rec.id,
      title: "Load button",
      incomplete: false,
      durationMs: res.durationMs,
      author: { kind: "agent", name: "Claude" },
      env: { url: fixture.url },
      files: { video: "video.mp4" },
    });
    expect(ex.manifest.env.browser).toMatch(/^Chrome \d+\.\d/);
    expect(ex.manifest.env.locale).toMatch(/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/);
    expect(ex.manifest.env.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(ex.manifest.env.os).toContain(process.platform);
    expect(ex.manifest.env.viewport.width).toBeGreaterThan(0);
    expect(ex.annotations).toEqual([]);
    expect(ex.comments).toEqual([]);
    // events.jsonl is in t order (network events arrive in finish order).
    const raw = (await readFile(join(rec.dir, "events.jsonl"), "utf8")).trimEnd().split("\n");
    const ts = raw.map((l) => (JSON.parse(l) as RecordingEvent).t);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
    expect(res.counts.network).toBe(ex.events.filter((e) => e.type === "network").length);
    // stop() disconnects; it does not close the user's Chrome.
    const version = await fetch(`http://127.0.0.1:${chrome.port}/json/version`);
    expect(version.ok).toBe(true);
    // stop() again returns the same result.
    expect(await rec.stop()).toEqual(res);
    expect(() => rec.addMark({ label: "late" })).toThrow(/stopped/);
    // Nothing is written after finalize.
    const after = await readFile(join(rec.dir, "events.jsonl"), "utf8");
    await page.click("#load");
    await sleep(500);
    expect(await readFile(join(rec.dir, "events.jsonl"), "utf8")).toBe(after);
  }, 60_000);

  it("the manifest is on disk during the recording, with incomplete true", async () => {
    const rec = await start();
    const ex = await readRecording(rec.dir);
    expect(ex.manifest.incomplete).toBe(true);
    expect(ex.manifest.id).toBe(rec.id);
    await rec.stop();
  }, 60_000);

  it("mark atMs is within 200 ms of the wall time when it was added", async () => {
    const before = Date.now();
    const rec = await start();
    const startedAt = Date.parse((await readRecording(rec.dir)).manifest.createdAt);
    expect(startedAt, `createdAt ${startedAt}, test start ${before}`).toBeGreaterThanOrEqual(before - 5);
    await sleep(700);
    const wall = Date.now();
    const m = rec.addMark({ label: "now" });
    expect(
      Math.abs(m.atMs - (wall - startedAt)),
      `atMs ${m.atMs}, wall - startedAt ${wall - startedAt} (wall ${wall}, startedAt ${startedAt})`,
    ).toBeLessThan(200);
    const fixed = rec.addMark({ label: "fixed", atMs: 123 });
    expect(fixed).toMatchObject({ id: "m2", atMs: 123 });
    await rec.stop();
    const ex = await readRecording(rec.dir);
    expect(ex.marks.map((x) => x.label)).toEqual(["now", "fixed"]);
  }, 60_000);

  it("kill Chrome mid-recording -> valid manifest with incomplete true and the events so far", async () => {
    const rec = await start();
    const page = await driver();
    await page.click("#load");
    await page.locator("#out").filter({ hasText: "ok=true" }).waitFor();
    rec.addMark({ label: "before crash" });
    await sleep(300);
    await chrome.kill("SIGKILL");

    const res = await rec.done;
    expect(res.incomplete).toBe(true);
    expect(res.counts.network).toBeGreaterThanOrEqual(2);
    const ex = await readRecording(rec.dir);
    expect(ex.manifest.incomplete).toBe(true);
    expect(ex.manifest.durationMs).toBeGreaterThan(0);
    expect(ex.marks).toHaveLength(1);
    expect(ex.events.some((e) => e.type === "action" && e.kind === "click")).toBe(true);
    expect(ex.events.filter((e) => e.type === "network").length).toBeGreaterThanOrEqual(2);
    expect(ex.events.some((e) => e.type === "info" && /disconnected/i.test(e.text))).toBe(true);
    // stop() after the auto-finalize returns the same result.
    expect(await rec.stop()).toEqual(res);
  }, 60_000);

  /** The tab already shows a page that keeps sending requests (an app left open). */
  async function busyOldPage(): Promise<void> {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    await page.goto(`${fixture.url}/?old=1`);
    await page.evaluate(() => void setInterval(() => void fetch("/api/ok?old=1").catch(() => {}), 50));
    await sleep(200);
  }

  async function oldPageEvents(keepPage: boolean): Promise<RecordingEvent[]> {
    await busyOldPage();
    const rec = await startRecording({ cdp: String(chrome.port), title: "Old page", home, ...(keepPage ? { keepPage } : {}) });
    recordings.push(rec);
    await sleep(500);
    await rec.stop();
    return (await readRecording(rec.dir)).events.filter((e) => JSON.stringify(e).includes("old=1"));
  }

  it("tab on another page at start -> blanked first: none of its requests in the recording", async () => {
    expect(await oldPageEvents(false)).toEqual([]);
  }, 60_000);

  it("keepPage -> records the page the tab shows (its requests are in)", async () => {
    expect((await oldPageEvents(true)).length).toBeGreaterThan(0);
  }, 60_000);

  it("goto fails -> info event, the token in the URL is redacted everywhere", async () => {
    const rec = await start({ url: "http://nonexistent.invalid/?token=abc" });
    await rec.stop();
    const ex = await readRecording(rec.dir);
    const info = ex.events.find((e) => e.type === "info" && e.text.startsWith("Could not open"));
    expect(info).toBeDefined();
    expect(JSON.stringify(ex.events)).not.toContain("abc");
    expect(JSON.stringify(ex.manifest)).not.toContain("abc");
  }, 60_000);

  /** Records a page that loads the user (`/api/me`), logs the name and adds a mark, with `hideIdentity`. */
  async function identityRun(hideIdentity: false | string[]): Promise<{ files: string; ex: Awaited<ReturnType<typeof readRecording>> }> {
    const rec = await startRecording({ cdp: String(chrome.port), title: "Bug for Jane Doe", url: fixture.url, home, hideIdentity });
    recordings.push(rec);
    const page = await driver();
    await page.evaluate(async () => {
      const r = await fetch("/api/me?email=jane%40example.com&q=Jane+Doe", {
        method: "POST",
        headers: { "content-type": "application/json", "x-owner": "Jane Doe" },
        body: JSON.stringify({ assignee: "jane@example.com", note: "Hi Doe" }),
      });
      console.log("user", await r.text());
    });
    await sleep(300);
    rec.addMark({ label: "Jane Doe opens the board", narration: "Doe clicks." });
    await rec.stop();
    const files = (
      await Promise.all(["events.jsonl", "manifest.json", "marks.json"].map((f) => readFile(join(rec.dir, f), "utf8")))
    ).join("\n");
    return { files, ex: await readRecording(rec.dir) };
  }

  it("hideIdentity -> name and email replaced in network URL, headers, bodies, console, marks and title", async () => {
    const { files, ex } = await identityRun(["Jane Doe", "jane@example.com"]);
    expect(files).not.toMatch(/jane|doe/i);
    const net = ex.events.find((e) => e.type === "network" && e.url.includes("/api/me"));
    expect(net).toMatchObject({ type: "network" });
    if (net?.type !== "network") throw new Error("no /api/me request");
    expect(net.url).toContain("email=[email]");
    expect(JSON.stringify(net)).toContain("[name]");
    expect(ex.events.some((e) => e.type === "console" && e.text.includes("[email]"))).toBe(true);
    expect(ex.marks[0]!.label).toBe("[name] opens the board");
    expect(ex.manifest.title).toBe("Bug for [name]");
    expect(ex.manifest.sanitizer.identity).toBeGreaterThan(5);
  }, 60_000);

  it("hideIdentity false -> name and email kept, no identity count", async () => {
    const { files, ex } = await identityRun(false);
    expect(files).toContain("Jane Doe");
    expect(files).toContain("jane@example.com");
    expect(ex.manifest.sanitizer.identity).toBeUndefined();
  }, 60_000);

  it("stop() during an auto-finalize -> same result, finalize runs once", async () => {
    const rec = await start();
    await chrome.kill("SIGKILL");
    const file = join(rec.dir, "events.jsonl");
    // The auto-finalize writes its info line first: wait for it, then call stop().
    for (let i = 0; i < 100 && !(await readFile(file, "utf8")).includes("Recording incomplete"); i++) await sleep(20);
    const [a, b] = await Promise.all([rec.stop(), rec.done]);
    expect(a).toEqual(b);
    expect(a.incomplete).toBe(true);
    const ex = await readRecording(rec.dir);
    expect(ex.events.filter((e) => e.type === "info" && e.text.startsWith("Recording incomplete"))).toHaveLength(1);
  }, 60_000);

  it("keepPage, 2 tabs open at start -> records the first, info event + warning with the sanitized URL", async () => {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const first = b.contexts()[0]!.pages()[0]!;
    await first.goto(`${fixture.url}/?token=abc`);
    const second = await b.contexts()[0]!.newPage();
    await second.goto(`${fixture.url}/page2?token=abc`);
    // "First" = the first page of the first context in a new connection (what a driver script sees).
    const fresh = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(fresh);
    const firstUrl = fresh.contexts()[0]!.pages()[0]!.url().replace("token=abc", "token=%5Bredacted%5D");
    const rec = await startRecording({ cdp: String(chrome.port), title: "Tabs", home, keepPage: true });
    recordings.push(rec);
    const text = `2 tabs open; recording the first one: ${firstUrl}`;
    expect(rec.warnings).toEqual([text]);
    await rec.stop();
    const ex = await readRecording(rec.dir);
    expect(ex.events.find((e) => e.type === "info" && e.text === text)).toMatchObject({ t: 0 });
    expect(ex.manifest.env.url).toBe(firstUrl);
    expect(JSON.stringify(ex.events)).not.toContain("abc");
  }, 60_000);

  it("LOOKHERE_AUTHOR sets the author name", async () => {
    vi.stubEnv("LOOKHERE_AUTHOR", "Jan");
    try {
      const rec = await start();
      await rec.stop();
      expect((await readRecording(rec.dir)).manifest.author).toEqual({ kind: "agent", name: "Jan" });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it("start at about:blank, script navigates -> env.url is the first http(s) URL, sanitized", async () => {
    const rec = await startRecording({ cdp: String(chrome.port), title: "Blank", home });
    recordings.push(rec);
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    await page.goto(`${fixture.url}/?token=abc`);
    await page.goto(`${fixture.url}/page2`);
    await rec.stop();
    const ex = await readRecording(rec.dir);
    expect(ex.manifest.env.url).toBe(`${fixture.url}/?token=%5Bredacted%5D`);
  }, 60_000);

  it("script sets a de-DE locale + Berlin time zone over CDP, then navigates -> env has them", async () => {
    const rec = await startRecording({ cdp: String(chrome.port), title: "Locale", home });
    recordings.push(rec);
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    const cdp = await b.contexts()[0]!.newCDPSession(page);
    await cdp.send("Emulation.setLocaleOverride", { locale: "de-DE" });
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Berlin" });
    // navigator.language follows the Accept-Language override, Intl follows the locale override.
    const { userAgent } = await cdp.send("Browser.getVersion");
    await cdp.send("Network.setUserAgentOverride", { userAgent, acceptLanguage: "de-DE,de" });
    await page.goto(fixture.url);
    await page.waitForTimeout(800);
    await rec.stop();
    const env = (await readRecording(rec.dir)).manifest.env;
    expect(env.locale).toBe("de-DE");
    expect(env.timezone).toBe("Europe/Berlin");
  }, 60_000);

  it("start at about:blank, load + hash change right after it -> env.url is the load URL", async () => {
    const rec = await startRecording({ cdp: String(chrome.port), title: "Hash", home });
    recordings.push(rec);
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    // The spa event comes while the load's history read may still be pending.
    await page.goto(`${fixture.url}/page2`, { waitUntil: "commit" });
    await page.evaluate("location.hash = \"x\"");
    await rec.stop();
    const ex = await readRecording(rec.dir);
    expect(ex.manifest.env.url).toBe(`${fixture.url}/page2`);
    const navs = ex.events.filter((e) => e.type === "navigation").map((e) => e.type === "navigation" && e.kind);
    expect(navs.slice(-2)).toEqual(["load", "spa"]);
  }, 60_000);

  it("tab still on the last page of an earlier recording, script navigates -> env.url is the first new URL", async () => {
    // Real flow: two recordings in a row on the same tab. The second one starts on the page where
    // the first one ended (not about:blank), then the script goes to its own start page.
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    await page.goto(`${fixture.url}/page2?left=over`);
    const rec = await startRecording({ cdp: String(chrome.port), title: "Reused tab", home });
    recordings.push(rec);
    await page.goto(`${fixture.url}/?token=abc`);
    await page.goto(`${fixture.url}/page2`);
    await rec.stop();
    const ex = await readRecording(rec.dir);
    const firstLoad = ex.events.find((e) => e.type === "navigation" && e.kind === "load");
    expect(firstLoad).toMatchObject({ url: `${fixture.url}/?token=%5Bredacted%5D` });
    expect(ex.manifest.env.url).toBe(`${fixture.url}/?token=%5Bredacted%5D`);
  }, 60_000);

  it("keepPage, tab on an http page, nothing navigates -> env.url is the start URL", async () => {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    await page.goto(`${fixture.url}/page2`);
    const rec = await startRecording({ cdp: String(chrome.port), title: "Still", home, keepPage: true });
    recordings.push(rec);
    await sleep(300);
    await rec.stop();
    expect((await readRecording(rec.dir)).manifest.env.url).toBe(`${fixture.url}/page2`);
  }, 60_000);

  it("start at about:blank, nothing loads -> env.url stays about:blank", async () => {
    const rec = await startRecording({ cdp: String(chrome.port), title: "Blank", home });
    recordings.push(rec);
    await sleep(300);
    await rec.stop();
    expect((await readRecording(rec.dir)).manifest.env.url).toBe("about:blank");
  }, 60_000);

  it("start at about:blank, navigation event missed (before Page.enable) -> env.url from page.url() at stop", async () => {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    // Drop every Page.frameNavigated event, as if the navigation committed before Page.enable.
    // (CDPSession sets `on` per instance, so patch `emit` on its prototype.)
    const probe = await b.contexts()[0]!.newCDPSession(page);
    const proto = Object.getPrototypeOf(probe) as { emit: (ev: string, ...args: unknown[]) => boolean };
    await probe.detach();
    const emit = proto.emit;
    const spy = vi.spyOn(proto, "emit").mockImplementation(function (this: unknown, ev: string, ...args: unknown[]) {
      const method = ev === "event" ? (args[0] as { method?: string } | undefined)?.method : ev;
      return method === "Page.frameNavigated" ? false : emit.call(this, ev, ...args);
    });
    try {
      const rec = await startRecording({ cdp: String(chrome.port), title: "Missed", home });
      recordings.push(rec);
      await page.goto(`${fixture.url}/?token=abc`);
      await rec.stop();
      const ex = await readRecording(rec.dir);
      expect(ex.events.filter((e) => e.type === "navigation" && e.kind === "load")).toEqual([]);
      expect(ex.manifest.env.url).toBe(`${fixture.url}/?token=%5Bredacted%5D`);
    } finally {
      spy.mockRestore();
    }
  }, 60_000);

  it("start at about:blank, only an iframe navigates -> env.url stays about:blank", async () => {
    const rec = await startRecording({ cdp: String(chrome.port), title: "Iframe", home });
    recordings.push(rec);
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    await page.setContent(`<iframe src="${fixture.url}/page2"></iframe>`);
    await page.frameLocator("iframe").locator("body").waitFor();
    await rec.stop();
    expect((await readRecording(rec.dir)).manifest.env.url).toBe("about:blank");
  }, 60_000);

  it("one tab -> no warnings", async () => {
    const rec = await start();
    expect(rec.warnings).toEqual([]);
    await rec.stop();
  }, 60_000);

  it("window.open in page -> an info event 'New tab opened' with the sanitized URL", async () => {
    const rec = await start();
    const page = await driver();
    await page.evaluate(`void window.open(${JSON.stringify(`${fixture.url}/page2?token=abc`)})`);
    await sleep(1500);
    await rec.stop();
    const ex = await readRecording(rec.dir);
    const info = ex.events.find((e) => e.type === "info" && e.text.startsWith("New tab opened"));
    expect(info).toBeDefined();
    expect((info as { text: string }).text).toBe(
      `New tab opened: ${fixture.url}/page2?token=%5Bredacted%5D (not recorded)`,
    );
    expect(JSON.stringify(ex.events)).not.toContain("abc");
  }, 60_000);

  it("input still inside its debounce at stop is written; password stays masked", async () => {
    const rec = await start();
    const page = await driver();
    await page.locator("#pw").pressSequentially("hunter2", { delay: 10 });
    await page.locator("#email").pressSequentially("jan@x.com", { delay: 10 });
    const res = await rec.stop(); // #email is still inside its 500 ms debounce
    const ex = await readRecording(rec.dir);
    const inputs = ex.events.filter((e): e is ActionEvent => e.type === "action" && e.kind === "input");
    expect(inputs.find((a) => a.selector === "#email")?.value).toBe("jan@x.com");
    expect(inputs.find((a) => a.selector === "#pw")).toMatchObject({ value: "•••", masked: true });
    expect(JSON.stringify(ex.events)).not.toContain("hunter2");
    expect(ex.manifest.sanitizer.inputs).toBeGreaterThanOrEqual(1);
    expect(res.counts.actions).toBe(inputs.length + ex.events.filter((e) => e.type === "action" && e.kind !== "input").length);
  }, 60_000);

  it("ffmpeg fails -> manifest + events still written, incomplete true, no video.mp4, info 'No video'", async () => {
    vi.stubEnv("LOOKHERE_FFMPEG", "/nonexistent/ffmpeg");
    try {
      const rec = await start();
      const page = await driver();
      await page.click("#load");
      await sleep(300);
      const res = await rec.stop();
      expect(res.incomplete).toBe(true);
      expect(existsSync(join(rec.dir, "video.mp4"))).toBe(false);
      const ex = await readRecording(rec.dir);
      expect(ex.manifest.incomplete).toBe(true);
      expect(ex.manifest.durationMs).toBeGreaterThan(0);
      expect(ex.events.some((e) => e.type === "info" && e.text.startsWith("No video: ffmpeg not found"))).toBe(true);
      expect(ex.events.some((e) => e.type === "action" && e.kind === "click")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it("click x/y are scaled to video px (frame width / CSS viewport width)", async () => {
    // 2400x1200 CSS is larger than the screencast cap (1920x1080) -> frame 1920x960, scale 0.8.
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
    drivers.push(b);
    const page = b.contexts()[0]!.pages()[0]!;
    const emu = await b.contexts()[0]!.newCDPSession(page);
    await emu.send("Emulation.setDeviceMetricsOverride", {
      width: 2400,
      height: 1200,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const rec = await start();
    await page.waitForLoadState("load");
    const box = (await page.locator("#load").boundingBox())!;
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    await page.mouse.click(cx, cy);
    await sleep(300);
    await rec.stop();
    const ex = await readRecording(rec.dir);
    const { width, height } = ex.manifest.env.viewport;
    expect(width).not.toBe(2400); // the frame size, not the CSS size
    const click = ex.events.find((e): e is ActionEvent => e.type === "action" && e.kind === "click")!;
    expect(Math.abs(click.x! - cx * (width / 2400))).toBeLessThanOrEqual(2);
    expect(Math.abs(click.y! - cy * (height / 1200))).toBeLessThanOrEqual(2);
    // The button box and the pointer moves are in video px too.
    const sx = width / 2400;
    expect(Math.abs(click.rect!.x - box.x * sx)).toBeLessThanOrEqual(2);
    expect(Math.abs(click.rect!.w - box.width * sx)).toBeLessThanOrEqual(2);
    const moves = ex.events.filter((e): e is ActionEvent => e.type === "action" && e.kind === "move");
    expect(moves.length).toBeGreaterThanOrEqual(1);
    expect(moves.at(-1)).toMatchObject({ x: click.x, y: click.y, selector: "" });
  }, 60_000);
  it("viewport grows mid-recording (setViewportSize) -> clicks and annotations map into the barred video", async () => {
    // Regression: Grafana repros called setViewportSize(1440x900) after the start in a 1440x812
    // window. ffmpeg fits the taller frames into the first frame size with bars left and right;
    // the recorder kept the first-frame scale, so overlays were up and left of the real element.
    const page = await driver();
    await page.setViewportSize({ width: 800, height: 450 });
    const rec = await start();
    await page.waitForLoadState("load");
    await sleep(500);
    await page.setViewportSize({ width: 800, height: 600 }); // taller: drawn 600 -> 450 high
    await sleep(800);
    await page.locator("#load").scrollIntoViewIfNeeded();
    const box = (await page.locator("#load").boundingBox())!;
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    await page.mouse.click(cx, cy);
    const ann = await rec.addAnnotation({ shape: "box", forMs: 1000, selector: "#load" });
    await sleep(300);
    await rec.stop();
    const ex = await readRecording(rec.dir);
    expect(ex.manifest.env.viewport).toEqual({ width: 800, height: 450 });
    // 800x600 into 800x450: s = 0.75, drawn 600x450, bars of 100 px left and right.
    const s = 0.75;
    const ox = 100;
    const click = ex.events.find((e): e is ActionEvent => e.type === "action" && e.kind === "click")!;
    expect(Math.abs(click.x! - (ox + cx * s))).toBeLessThanOrEqual(2);
    expect(Math.abs(click.y! - cy * s)).toBeLessThanOrEqual(2);
    expect(Math.abs(click.rect!.x - (ox + box.x * s))).toBeLessThanOrEqual(2);
    expect(Math.abs(ann.rect.x - (ox + box.x * s))).toBeLessThanOrEqual(2);
    expect(Math.abs(ann.rect.y - box.y * s)).toBeLessThanOrEqual(2);
    expect(Math.abs(ann.rect.w - box.width * s)).toBeLessThanOrEqual(2);
    const info = ex.events.find((e) => e.type === "info" && e.text.startsWith("Viewport changed"));
    expect(info).toMatchObject({ text: "Viewport changed to 800x600 CSS px; the video shows it smaller, with bars." });
  }, 60_000);
});
