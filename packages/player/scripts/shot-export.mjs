// Screenshots of the HTML export of the CLI sample at 1440x900, light and dark:
// shots/export-{light,dark}.png. Uses the built CLI (pnpm build first) and a headless
// Chrome with a temp profile (no CDP port).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = join(root, "../cli");
const out = join(root, "shots");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "lookhere-shot-export-"));
try {
  const file = join(tmp, "load-fails-with-500.lookhere.html");
  execFileSync(process.execPath, [join(cli, "dist/main.js"), "export", join(cli, "test/sample"), "--out", file]);
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  for (const scheme of ["light", "dark"]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme, offline: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(pathToFileURL(file).href);
    await page.waitForSelector('[data-testid="timeline"]');
    await page.evaluate(() => document.fonts.ready);
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    for (const k of ["m", "m"]) await page.keyboard.press(k);
    await page.waitForTimeout(400);
    const shot = join(out, `export-${scheme}.png`);
    await page.screenshot({ path: shot });
    console.log(shot + (errors.length ? `  (page errors: ${errors.join(" | ")})` : ""));
    await ctx.close();
  }
  await browser.close();
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
