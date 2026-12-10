// Screenshots of the dev page at 1440x900, light and dark, into shots/.
// Starts its own Vite dev server and a headless Chrome with a temp profile (no CDP port).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "shots");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// name, query, what to do before the shot: keys to press ("m" = next step, "1"-"5" = panel
// tab, "s" = dock scope, "d" = dock collapse), then an optional element to click. Every shot is taken in light and dark.
const BASE = [
  ["player", "", ["m", "m"]],
  ["annotations", "?demo=annotations", ["m"]],
  ["novideo", "?demo=novideo", ["m", "m", "m"]],
  ["captions", "?demo=captions", ["m"]],
  // Agent cursor (?demo=cursor): the first use enters from far away (mid-travel at 0.4 s), the Load click
  // (ripple + flash), the travel from Load to the "Page 2" hover, the hover rest (with the field outlines),
  // and after the Crash click and its scroll (ripple, no flash).
  ["cursor-entry", "?demo=cursor", [".", ".", ".", ".", ".", ".", ".", ".", ".", "."]],
  ["cursor-click", "?demo=cursor", ["m", ".", ".", ".", ".", "."]],
  ["cursor-travel", "?demo=cursor", ["m", "m", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ",", ","]],
  ["cursor-hover", "?demo=cursor", ["m", "m"]],
  ["cursor", "?demo=cursor", ["m", "m", "m", ".", ".", ".", ".", "."]],
  ["tab-actions", "", ["m", "m", "1"]],
  ["tab-console", "", ["m", "m", "2"]],
  ["tab-network", "", ["m", "m", "3"]],
  ["tab-info", "", ["m", "m", "4"]],
  ["tab-agent", "", ["m", "m", "5"]],
  ["dock-collapsed", "", ["m", "m", "d"]],
  // A phone: the columns stack and the page scrolls (390x844).
  ["mobile", "", ["m", "m"], undefined, { width: 390, height: 844 }],
  // The network drawer, open on the 500 row ("s" = All rows, the 500 is not in step 2).
  ["network-drawer", "?demo=bodies", ["m", "m", "3", "s"], '[aria-label="Network"] li:has-text("500") button'],
  // Evidence dock settings (localStorage "lookhere.dock"): a tall dock at the bottom, the dock on the right,
  // and the right side on a phone (falls back to the bottom).
  ["dock-tall", "", ["m", "m", "3"], undefined, undefined, { side: "bottom", bottom: 520, right: null }],
  ["dock-right", "", ["m", "m", "2"], undefined, undefined, { side: "right", bottom: null, right: 560 }],
  ["dock-right-mobile", "", ["m", "m"], undefined, { width: 390, height: 844 }, { side: "right", bottom: null, right: 560 }],
];
// SHOT_ONLY=mobile,player takes only those shots.
const only = process.env.SHOT_ONLY?.split(",");
const SHOTS = BASE.filter(([name]) => !only || only.includes(name)).flatMap(([name, query, keys, click, viewport, dock]) =>
  ["light", "dark"].map((scheme) => [name, query, scheme, keys, click, viewport, dock]),
);

mkdirSync(out, { recursive: true });
const server = await createServer({
  root,
  configFile: join(root, "vite.config.ts"),
  server: { port: 0 },
  logLevel: "warn",
});
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error("vite did not start");

const profile = mkdtempSync(join(tmpdir(), "lookhere-shot-"));
const ctxs = [];
try {
  for (const [name, query, scheme, keys, click, viewport, dock] of SHOTS) {
    const ctx = await chromium.launchPersistentContext(profile, {
      executablePath: chrome,
      headless: true,
      viewport: viewport ?? { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: scheme,
    });
    ctxs.push(ctx);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    // The profile is shared: set (or clear) the dock setting before the page loads, so shots do not leak into each other.
    await page.addInitScript((d) => {
      if (d) localStorage.setItem("lookhere.dock", d);
      else localStorage.removeItem("lookhere.dock");
    }, dock ? JSON.stringify(dock) : null);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(url + query);
    await page.waitForSelector('[data-testid="timeline"]');
    await page.evaluate(() => document.fonts.ready);
    // Keys go through the real shortcuts (also checks them end to end).
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    for (const k of keys) await page.keyboard.press(k);
    if (click) {
      await page.locator(click).first().click();
      await page.waitForSelector('[role="dialog"]');
    }
    await page.waitForTimeout(click ? 700 : 400);
    const file = join(out, `${name}-${scheme}.png`);
    await page.screenshot({ path: file });
    console.log(file + (errors.length ? `  (page errors: ${errors.join(" | ")})` : ""));
    await ctx.close();
  }
} finally {
  for (const c of ctxs) await c.close().catch(() => {});
  await server.close();
  rmSync(profile, { recursive: true, force: true });
}
