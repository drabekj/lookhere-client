import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "@lookhere/playwright";
import { NASTY_TEXT, NASTY_TITLE, SAMPLE } from "./globalSetup";

const dir = () => process.env.LOOKHERE_E2E_DIR!;
const url = (name: string) => pathToFileURL(join(dir(), name)).href;
const marks = JSON.parse(readFileSync(join(SAMPLE, "marks.json"), "utf8")) as { atMs: number; label: string }[];

async function open(page: Page, name: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url(name));
  await expect(page.getByTestId("timeline")).toBeVisible();
  return errors;
}

const currentMs = (page: Page) => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime * 1000);

test("open the file:// URL: the video plays, the Network tab shows the 500 row, a step click seeks", async ({ page }) => {
  const errors = await open(page, "sample.lookhere.html");
  await expect(page).toHaveTitle("Load fails with 500");
  await expect(page.locator("footer")).toHaveText(/^Made with lookhere \(format 1\.\d+\.\d+\)$/);

  await page.locator("video").evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 1 ? r(0) : (v.onloadedmetadata = r))));
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(1000);
  expect(await currentMs(page)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Pause", exact: true }).click();

  await page.getByRole("tab", { name: /Network/ }).click(); // opens the collapsed dock
  await page.getByRole("radio", { name: "All", exact: true }).first().click(); // the 500 is in a later step
  await expect(page.locator('[aria-label="Network"] li').filter({ hasText: "500" }).first()).toBeVisible();

  await page.getByRole("region", { name: "Steps" }).getByRole("button", { name: new RegExp(marks[1]!.label.replace(/^\d+\.\s*/, "")) }).click(); // the rail drops the "2." prefix
  await expect.poll(() => currentMs(page)).toBeGreaterThan(marks[1]!.atMs - 100);
  expect(Math.abs((await currentMs(page)) - marks[1]!.atMs)).toBeLessThanOrEqual(100);
  expect(errors).toEqual([]);
});

test("works offline: no request other than file:, blob: and data:", async ({ browser }) => {
  const ctx = await browser.newContext({ offline: true });
  const page = await ctx.newPage();
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  const errors = await open(page, "sample.lookhere.html");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(500);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('14px "IBM Plex Sans Variable"'))).toBe(true);
  expect(urls.length).toBeGreaterThan(0);
  for (const u of urls) expect(u).toMatch(/^(file|blob|data):/);
  expect(errors).toEqual([]);
  await ctx.close();
});

test('a title or console text containing "</script>" does not break the page', async ({ page }) => {
  const errors = await open(page, "nasty.lookhere.html");
  await expect(page).toHaveTitle(NASTY_TITLE);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NASTY_TITLE);
  expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();
  await page.getByRole("tab", { name: /Console/ }).click();
  await expect(page.getByText(NASTY_TEXT).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("no video: the no-video state", async ({ page }) => {
  await open(page, "novideo.lookhere.html");
  await expect(page.getByText("No video was recorded")).toBeVisible();
});

test("Copy for agent: the menu items copy and download", async ({ page }) => {
  await open(page, "sample.lookhere.html");
  const menu = page.getByRole("button", { name: /Copy for agent/ });
  await menu.click();
  for (const name of ["Fix it", "Summarize", "Write E2E test", "Write Jira ticket", "Copy data for agent", "Download JSON file"]) {
    await expect(page.getByRole("menuitem", { name })).toBeVisible();
  }
  // file:// has no Clipboard API permission here: the textarea fallback copies.
  await page.getByRole("menuitem", { name: "Copy data for agent" }).click();
  await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible();

  await menu.click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: "Download JSON file" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("load-fails-with-500.lookhere.json");
  const data = JSON.parse(readFileSync((await download.path())!, "utf8")) as { manifest: { title: string }; marks: unknown[] };
  expect(data.manifest.title).toBe("Load fails with 500");
  expect(data.marks).toHaveLength(3);
});

test("no Clipboard API (some file:// pages): the fallback copies the prompt with data", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined });
    const w = window as { __copied?: string[] };
    w.__copied = [];
    window.addEventListener("copy", (e) => w.__copied!.push(e.clipboardData?.getData("text/plain") ?? ""));
  });
  await open(page, "sample.lookhere.html");
  await page.getByRole("button", { name: /Copy for agent/ }).click();
  await page.getByRole("menuitem", { name: "Fix it" }).click();
  await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible();
  const copied = await page.evaluate(() => (window as { __copied?: string[] }).__copied ?? []);
  expect(copied).toHaveLength(1);
  expect(copied[0]).toMatch(/^Find the root cause of this bug/);
  expect(copied[0]).toContain("/api/fail → 500");
});

test("the Agent tab CLI snippets name this file", async ({ page }) => {
  await open(page, "sample.lookhere.html");
  await page.getByRole("tab", { name: /Agent/ }).click();
  await expect(page.getByText("lookhere read summary 'sample.lookhere.html'")).toBeVisible();
});
