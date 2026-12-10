// Action sounds in a real browser: each click, tick and URL submit sound starts on the audio clock so that it plays
// at its `t` of the video (submit: the navigation `startT`), at 1x and 2x. Pause, "Action sounds" off and mute stop them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "@lookhere/playwright";
import { SAMPLE, SCROLL, TYPED_NAV } from "./globalSetup";

// The play click is a real user gesture: the AudioContext runs in headless Chrome without an autoplay flag,
// and its clock advances (checked below).

const url = () => pathToFileURL(join(process.env.LOOKHERE_E2E_DIR!, "sounds.lookhere.html")).href;
const clicks = readFileSync(join(SAMPLE, "events.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as { t: number; type: string; kind?: string })
  .filter((e) => e.type === "action" && e.kind === "click")
  .map((e) => e.t);

/** One AudioBufferSourceNode.start call, seen from the page. */
type Start = { when: number; ctxNow: number; videoT: number; rate: number; lat: number; dur: number; at: number; stopped: boolean };

// Runs before the page scripts: logs each start (and a stop before the start time = never heard).
function hook() {
  const w = window as unknown as { __starts: Start[]; __ctx?: AudioContext; __gains: GainNode[] };
  w.__starts = [];
  w.__gains = [];
  const start = AudioBufferSourceNode.prototype.start;
  const stop = AudioBufferSourceNode.prototype.stop;
  const log = new WeakMap<AudioBufferSourceNode, Start>();
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when?: number, ...rest: number[]) {
    const ctx = this.context as AudioContext;
    w.__ctx = ctx;
    const v = document.querySelector("video")!;
    const e: Start = {
      when: when ?? 0,
      ctxNow: ctx.currentTime,
      videoT: v.currentTime,
      rate: v.playbackRate,
      lat: (ctx.baseLatency || 0) + (ctx.outputLatency || 0),
      dur: this.buffer?.duration ?? 0,
      at: performance.now(),
      stopped: false,
    };
    log.set(this, e);
    w.__starts.push(e);
    return start.call(this, when, ...rest);
  } as typeof start;
  AudioBufferSourceNode.prototype.stop = function (this: AudioBufferSourceNode, ...args: number[]) {
    const e = log.get(this);
    if (e) e.stopped = e.when > this.context.currentTime;
    return stop.apply(this, args as []);
  } as typeof stop;
  const createGain = AudioContext.prototype.createGain;
  AudioContext.prototype.createGain = function (this: AudioContext) {
    const g = createGain.call(this);
    w.__gains.push(g);
    return g;
  };
}

const starts = (page: Page) => page.evaluate(() => (window as unknown as { __starts: Start[] }).__starts);
/** Video ms where the sound reaches the ears. */
const implied = (s: Start) => s.videoT * 1000 + (s.when + s.lat - s.ctxNow) * s.rate * 1000;
/** Each kind has its own buffer; tell them apart by length (click 96, submit 40, tick 25, key 24 ms). */
const kindOf = (s: Start) => (s.dur > 0.06 ? "click" : s.dur > 0.035 ? "submit" : s.dur > 0.0245 ? "tick" : "key");
const isClick = (s: Start) => kindOf(s) === "click";

async function open(page: Page) {
  await page.addInitScript(hook);
  await page.goto(url());
  await expect(page.getByTestId("timeline")).toBeVisible();
  await page.locator("video").evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 1 ? r(0) : (v.onloadedmetadata = r))));
}

async function settings(page: Page, item: string, optional = false) {
  await page.getByRole("button", { name: "Playback settings" }).click();
  const el = page.getByRole("menuitemcheckbox", { name: item }).or(page.getByRole("menuitemradio", { name: item, exact: true }));
  await expect(page.getByRole("menu")).toBeVisible();
  if (!optional || (await el.count())) await el.click();
  else await page.keyboard.press("Escape");
}

async function playThrough(page: Page, rate: number) {
  await settings(page, "Speed up quiet parts", true); // off: a fixed rate (shown only when the video has quiet parts)
  if (rate !== 1) await settings(page, `${rate}x`);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.locator("video").evaluate((v: HTMLVideoElement) => new Promise((r) => (v.ended ? r(0) : v.addEventListener("ended", r, { once: true }))));
}

for (const rate of [1, 2]) {
  test(`at ${rate}x each click, tick and URL submit sound plays within 40 ms of its t`, async ({ page }) => {
    await open(page);
    await playThrough(page, rate);
    const all = await starts(page);
    // The audio clock moves in headless Chrome: the context ran for the whole play.
    const state = await page.evaluate(() => (window as unknown as { __ctx?: AudioContext }).__ctx?.state);
    expect(state).toBe("running");
    const heard = all.filter((s) => !s.stopped);
    expect(heard.every((s) => s.rate === rate)).toBe(true);
    const clickTimes = heard.filter(isClick).map(implied);
    expect(clickTimes).toHaveLength(clicks.length);
    clickTimes.forEach((ms, i) => expect(Math.abs(ms - clicks[i]!), `click ${clicks[i]} heard at ${ms.toFixed(1)}`).toBeLessThanOrEqual(40));
    const tickTimes = heard.filter((s) => kindOf(s) === "tick").map(implied);
    expect(tickTimes).toHaveLength(SCROLL.ticks.length);
    tickTimes.forEach((ms, i) => expect(Math.abs(ms - (SCROLL.t + SCROLL.ticks[i]!))).toBeLessThanOrEqual(40));
    // Typed URL: the keys end before the submit, the first submit note is at startT, the second 70 ms later.
    const S = TYPED_NAV.startT;
    const submitTimes = heard.filter((s) => kindOf(s) === "submit").map(implied);
    expect(submitTimes).toHaveLength(2);
    expect(Math.abs(submitTimes[0]! - S), `submit heard at ${submitTimes[0]!.toFixed(1)}, startT ${S}`).toBeLessThanOrEqual(40);
    expect(Math.abs(submitTimes[1]! - (S + 70))).toBeLessThanOrEqual(40);
    const keyTimes = heard.filter((s) => kindOf(s) === "key").map(implied);
    expect(keyTimes.length).toBeGreaterThanOrEqual(6);
    expect(keyTimes.length).toBeLessThanOrEqual(10);
    expect(Math.max(...keyTimes)).toBeLessThan(S - 80);
    expect(Math.min(...keyTimes)).toBeGreaterThan(clicks[0]!);
  });
}

test("pause: a scheduled click sound is stopped, no sound starts after the pause", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  // Pause as soon as the first click sound is scheduled (it starts up to 200 ms later).
  const pausedAt = await page.evaluate(
    () =>
      new Promise<number>((r) => {
        const w = window as unknown as { __starts: Start[] };
        const id = setInterval(() => {
          if (!w.__starts.length) return;
          clearInterval(id);
          (document.querySelector('button[aria-label="Pause"]') as HTMLButtonElement).click();
          r(performance.now());
        }, 5);
      }),
  );
  await page.waitForTimeout(1500);
  const all = await starts(page);
  expect(all.length).toBeGreaterThan(0);
  expect(all.filter((s) => s.at > pausedAt)).toEqual([]);
  expect(all.filter((s) => !s.stopped)).toEqual([]);
});

test('"Action sounds" off in Playback settings: no sound starts', async ({ page }) => {
  await open(page);
  await settings(page, "Action sounds");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(1500);
  expect(await starts(page)).toEqual([]);
});

test("muted: the master gain is 0", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => (await starts(page)).length).toBeGreaterThan(0);
  await page.locator("video").evaluate((v: HTMLVideoElement) => (v.muted = true));
  // The master is the first gain node of the context.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __gains: GainNode[] }).__gains[0]?.gain.value)).toBe(0);
});

// The address pill: the typed URL types in step with the key sounds, then submits at startT. A pure function of video time,
// so a seek shows the same state as playing through.
test("typed URL: the address pill types the URL before startT and shows it in full at the submit", async ({ page }) => {
  await open(page);
  const card = page.getByTestId("intro-card");
  if (await card.count()) await card.click();
  const seekTo = async (ms: number) => {
    await page.locator("video").evaluate((v: HTMLVideoElement, s: number) => new Promise((r) => {
      v.addEventListener("seeked", r, { once: true });
      v.currentTime = s;
    }), ms / 1000);
  };
  const S = TYPED_NAV.startT;
  const pill = page.getByTestId("address-pill");
  const text = page.getByTestId("address-text");
  await seekTo(S - 130);
  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute("data-phase", "typing");
  expect(TYPED_NAV.url.startsWith((await text.textContent())!)).toBe(true);
  await seekTo(S + 50);
  await expect(pill).toHaveAttribute("data-phase", "submitted");
  await expect(text).toHaveText(TYPED_NAV.url.replace(/\/$/, ""));
  // Said once: no "Opened" chip for the same load.
  await expect(page.getByTestId("action-caption")).toHaveCount(0);
  await seekTo(S + 900);
  await expect(pill).toHaveCount(0);
});
